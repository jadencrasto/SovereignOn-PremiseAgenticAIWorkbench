"""Offline interrupted suggestion recovery with the durable startup path."""
from test_a22_async_offline import run_offline
from test_l2_local_turns import api_client, login
from test_l3_durable_history import durable_environment
from test_l42_2_saved_suggestions import prepare, history

from backend.local_investigation_suggestions import SavedSuggestionAnalysis, SuggestionStore
from backend.local_investigations import InvestigationConflict
import pytest


def test_startup_retires_only_requested_analysis_once_and_blocks_late_completion(durable_environment, capsys):
    _, make_app = durable_environment

    async def exercise():
        first = make_app('durable')
        async with first.router.lifespan_context(first), api_client(first) as client:
            await login(client, capsys)
            uri, evidence, command = await prepare(client)
            investigation_id = uri.rsplit('/', 1)[1]
            owner = first.state.local_viewer_id
            store = SuggestionStore(first.state.local_investigations.path)
            row = evidence[0]
            analysis_id = store.begin(owner, investigation_id, SavedSuggestionAnalysis.model_validate(command),
                                      'fixture', {'evidence': [{key: row[key] for key in ('id', 'version', 'role')}],
                                                  'model_digest': None})
            assert (await history(client, uri, 2))['analyses'][0]['state'] == 'requested'

        for _ in range(2):
            reopened = make_app('durable')
            async with reopened.router.lifespan_context(reopened), api_client(reopened) as client:
                await login(client, capsys)
                results = (await history(client, uri, 2))['analyses']
                assert len(results) == 1
                assert results[0]['id'] == analysis_id
                assert results[0]['request_id'] == command['request_id']
                assert results[0]['state'] == 'failed'
                events = (await client.get(uri + '/events')).json()['items']
                recovered = [event for event in events if event['kind'] == 'suggestion_analysis_interrupted']
                assert len(recovered) == 1
                assert recovered[0]['payload']['analysis_id'] == analysis_id
                assert not any(event['kind'] == 'suggestion_analysis_completed' for event in events)
                with pytest.raises(InvestigationConflict) as failure:
                    store.complete(owner, investigation_id, 2, analysis_id, [])
                assert failure.value.code == 'SUGGESTION_STATE_INVALID'

    run_offline(exercise())
