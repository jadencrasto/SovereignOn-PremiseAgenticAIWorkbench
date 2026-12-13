"""Cross-feature test of inspection, investigation membership and review boundaries."""

import asyncio

from backend.rag.local_conclusions import selected_location
from test_l2_local_turns import api_client, history_path, login, new_turn
from test_l3_durable_history import durable_environment
from test_l9_local_knowledge import fixture_selection
from test_l15_local_documents import _pdf
from test_l17_grounded_drafts import draft_from
from test_l41_1_investigations import CONTENT, PATH
from test_l42_1_investigation_plan import owned_uri, plan
from test_l43_final_investigation_reports import generate, get_report, review
from test_l46_1_workflow_templates import reference
from test_l46_2_template_execution import ANALYZE
from test_l47_1_workflow_integrity import execute, owned_json, prepare_turn, register


def test_chat_citation_and_saved_investigation_have_separate_attachment_and_review_routes(
    durable_environment, capsys, monkeypatch,
):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client, api_client(app) as guest:
            await login(client, capsys)
            fixture_selection(app, monkeypatch)

            created = await client.post(PATH, json=CONTENT)
            assert created.status_code == 201, created.text
            uri = owned_uri(created.json())
            evidence = uri + '/evidence'
            original_events = (await owned_json(client, uri + '/events'))['items']
            source = await register(client, 'registered-pressure.pdf', _pdf())
            turn = await new_turn(client)
            await execute(client, await prepare_turn(client, turn, ANALYZE, [source],
                                                    question='What is the P-501 normal pressure?'))
            session = await owned_json(client, history_path(turn))
            prompt, answer = session['messages']
            assert prompt['turn']['assistant_id'] == answer['id']
            citation, = answer['local_knowledge']['citations']
            assert (await owned_json(client, uri))['version'] == 1
            assert (await owned_json(client, evidence))['items'] == []
            assert (await owned_json(client, uri + '/events'))['items'] == original_events
            assert (await get_report(client, uri, 1))['items'] == []
            assert (await owned_json(client, history_path(turn) + '/drafts'))['drafts'] == []
            empty = await plan(client, uri, 1)
            assert empty['conclusions'] == empty['actions'] == []

            search = await client.post('/api/chat/local-knowledge/investigation/search', json={
                'query': 'P-501 normal pressure', 'source': reference(source),
            })
            assert search.status_code == 200, search.text
            hit, = [item for item in search.json()['items']
                    if item['citation']['passage_id'] == citation['passage_id']]
            location = selected_location(hit['citation'])
            assert location == selected_location(citation)
            assert reference(hit['reference']) == reference(citation)
            assert hit['citation']['excerpt'] == citation['excerpt']
            assert (await owned_json(client, evidence))['items'] == []
            association = {'expected_version': 1, 'role': 'current', 'reference': hit['reference'], 'location': location}
            assert (await guest.post(evidence, json=association)).status_code == 401
            attached = await client.post(evidence, json=association)
            assert attached.status_code == 201 and attached.json()['version'] == 2, attached.text

            # Navigate back through the saved investigation and load the persisted association.
            assert (await owned_json(client, uri))['version'] == 2
            member, = (await owned_json(client, evidence))['items']
            assert member['role'] == 'current' and member['review'] == 'unreviewed'
            assert member['location'] == location and member['reference'] == hit['reference']
            assert member['proof']['citation']['excerpt'] == citation['excerpt']

            _, draft_path, draft = await draft_from(client, turn, 'Create a report about these pump findings.',
                                                     turns=[turn['turn_id']])
            assert draft['state'] == 'draft'
            generated = await generate(client, uri, 2)
            assert generated.status_code == 200, generated.text
            report = await get_report(client, uri, 2, generated.json()['id'])
            captured, = report['input']['evidence']
            assert captured['id'] == member['id'] and captured['role'] == 'current'
            assert report['state'] == 'generated' and report['reviewed_at'] is None
            assert report['content']['conclusions'] == report['content']['actions'] == []

            acknowledgement = await review(client, uri, 2, report)
            assert acknowledgement.status_code == 200, acknowledgement.text
            assert acknowledgement.json()['state'] == 'acknowledged'
            assert (await owned_json(client, f"{draft_path}/revisions/{draft['revision']}"))['state'] == 'draft'
            approval = await client.post(draft_path + '/approve', json={'revision': draft['revision']})
            assert approval.status_code == 200 and approval.json()['state'] == 'approved', approval.text
            assert await get_report(client, uri, 2, report['id']) == acknowledgement.json()

    asyncio.run(exercise())
