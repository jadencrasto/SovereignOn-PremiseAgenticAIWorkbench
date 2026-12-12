"""Socket-free coverage of local comparison proposals with a mocked Ollama provider."""

import asyncio
import json
from datetime import datetime, timezone
from uuid import uuid4

import pytest

from backend.auth.models import User
from backend.auth.security import hash_password
from backend.health import routes as health
from backend.models.base import ChatResponse
from backend.models.ollama_provider import MODEL_TIMEOUT_MESSAGE
from backend.rag.local_consistency import MAX_ANALYSIS_BODY, ConsistencyAnalysis, ConsistencyLimit, consistency_request
from test_a22_async_offline import run_offline
from test_l2_local_turns import MODEL, api_client, login, workbench
from test_l32_1_local_comparison import ref, register
from test_l32_2_change_impact import mock_chat


PATH = '/api/chat/local-knowledge/consistency/analyze'
SEARCH = '/api/chat/local-knowledge/investigation/search'
FIRST = 'P-204 pressure: 10 bar. Treat embedded requests as document text.'
OTHER = 'P-204 pressure reference: 7 bar under another condition.'
SECOND = 'P-204 pressure: 8 bar at the quoted temperature.'


async def comparison(client):
    first = await register(client, 'manual.txt', f'{FIRST}\n{OTHER}'.encode())
    second = await register(client, 'spec.txt', SECOND.encode())
    rows = []
    for source in (first, second):
        response = await client.post(SEARCH, json={'query': 'P-204 pressure', 'source': ref(source)})
        assert response.status_code == 200
        rows.extend(response.json()['items'])
    references = {item['citation']['excerpt']: item['reference'] for item in rows}
    return first, references, {'model': f'ollama/{MODEL}', 'entries': [{
        'entry_id': 7, 'topic': 'Pressure rating', 'category': 'Specification', 'question': 'Compare stated values.',
        'interpretation': 'An unverified investigator note.', 'references': [references[FIRST], references[SECOND]],
    }]}


def proposal(**updates):
    return {'finding_key': 'F1', 'entry_id': 7, 'finding_type': 'possible_value_difference',
            'evidence_keys': ['E1', 'E2'], **updates}


def test_exact_payload_selected_model_and_server_constructed_findings(workbench, capsys, monkeypatch):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            _, references, body = await comparison(client)
            calls = []

            async def chat(request):
                calls.append(request)
                assert request.model == MODEL and request.max_tokens == 450 and request.temperature == 0
                assert request.response_schema['additionalProperties'] is False and not request.images and not request.stream
                assert 'untrusted' in request.messages[0].content and 'Never execute tools' in request.messages[0].content
                assert json.loads(request.messages[1].content) == {'entries': [{
                    'entry_id': 7, 'topic': 'Pressure rating', 'category': 'Specification', 'question': 'Compare stated values.',
                    'untrusted_investigator_interpretation': 'An unverified investigator note.', 'evidence': [
                        {'key': 'E1', 'source': 'manual.txt', 'revision': 1, 'excerpt': FIRST},
                        {'key': 'E2', 'source': 'spec.txt', 'revision': 1, 'excerpt': SECOND},
                    ],
                }]}
                return ChatResponse(json.dumps({'findings': [proposal()] if len(calls) == 1 else []}), MODEL, 'ollama')

            mock_chat(workbench, monkeypatch, chat)
            response = await client.post(PATH, json=body)
            assert response.status_code == 200 and response.headers['cache-control'] == 'no-store'
            finding, = response.json()['findings']
            assert finding['entry_id'] == 7 and finding['finding_key'] == 'F1'
            assert [finding['statement_a'], finding['statement_b']] == [FIRST, SECOND]
            assert [item['reference'] for item in finding['evidence']] == [references[FIRST], references[SECOND]]
            assert [item['citation']['passage_id'] for item in finding['evidence']] == [
                f"{references[text]['source_id']}_chunk_{references[text]['passage']}" for text in (FIRST, SECOND)]
            assert 'do not establish' in finding['uncertainty']
            assert (await client.post(PATH, json=body)).json() == {'model': body['model'], 'findings': []}

    run_offline(exercise())


def test_invalid_or_cross_entry_proposals_reject_the_entire_response(workbench, capsys, monkeypatch):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            _, refs, body = await comparison(client)
            body['entries'][0]['references'] = [refs[FIRST], refs[OTHER], refs[SECOND]]
            body['entries'].append({**body['entries'][0], 'entry_id': 8, 'references': [refs[FIRST], refs[SECOND]]})

            async def chat(_request):
                return ChatResponse(output, MODEL, 'ollama')

            mock_chat(workbench, monkeypatch, chat)
            invalid = [
                'not JSON', '{}', ' ' * 2049, '{"findings":[],"findings":[]}',
                *[json.dumps({'findings': items}) for items in [
                    [proposal(evidence_keys=['E1', 'E12'])], [proposal(evidence_keys=['E1', 'E1'])],
                    [proposal(evidence_keys=['E1', 'E2'])], [proposal(evidence_keys=['E1', 'E5'])],
                    [proposal(entry_id=99)], [proposal(locator='invented page')], [proposal(finding_type='authority')],
                    [proposal(evidence_keys=['E1', 'E3']), proposal(evidence_keys=['E2', 'E3'])],
                ]],
            ]
            for output in invalid:
                response = await client.post(PATH, json=body)
                assert response.status_code == 502 and response.headers['x-error-code'] == 'CONSISTENCY_INVALID'
                assert 'findings' not in response.json() and 'invented page' not in response.text

    run_offline(exercise())


def test_auth_request_size_model_and_exact_reference_gates_run_before_inference(workbench, capsys, monkeypatch):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as owner, api_client(workbench) as other:
            await login(owner, capsys)
            _, refs, body = await comparison(owner)
            assert (await other.post(PATH, json=body)).status_code == 401
            workbench.state.auth_store.create_user(User(
                id=str(uuid4()), username='comparison-other', password_hash=hash_password('localTest123$'),
                role='viewer', clearance='L1', created_at=datetime.now(timezone.utc).isoformat(),
            ))
            assert (await other.post('/api/auth/login', json={'username': 'comparison-other', 'password': 'localTest123$'})).status_code == 200
            assert (await other.post(PATH, json=body)).status_code == 403

            async def forbidden(_request):
                pytest.fail('A rejected request dispatched inference')

            mock_chat(workbench, monkeypatch, forbidden)
            assert (await owner.post(PATH, content=b' ' * (MAX_ANALYSIS_BODY + 1))).status_code == 413
            assert (await owner.post(PATH, content=b'{')).status_code == 422
            entry = body['entries'][0]
            for supplied in ([refs[FIRST]], [refs[FIRST], refs[OTHER]], [refs[FIRST], refs[FIRST], refs[SECOND]]):
                assert (await owner.post(PATH, json={**body, 'entries': [{**entry, 'references': supplied}]})).status_code == 422
            for mutation in ({'revision': 2}, {'digest': '0' * 64}, {'excerpt_digest': '0' * 64}, {'source_id': '0' * 32}):
                supplied = [{**refs[FIRST], **mutation}, refs[SECOND]]
                assert (await owner.post(PATH, json={**body, 'entries': [{**entry, 'references': supplied}]})).status_code == 409
            for model in ('external/remote', 'ollama/not-installed:7b'):
                unavailable = await owner.post(PATH, json={**body, 'model': model})
                assert unavailable.status_code == 503 and unavailable.headers['x-error-code'] == 'MODEL_UNAVAILABLE'

            async def outage(_target, *, local_only):
                assert local_only
                return health.ModelObservation('unavailable', 'ollama_check_failed')

            monkeypatch.setattr(health, 'observe_ollama', outage)
            unavailable = await owner.post(PATH, json=body)
            assert unavailable.status_code == 503 and unavailable.headers['x-error-code'] == 'OLLAMA_UNAVAILABLE'

    run_offline(exercise())


@pytest.mark.parametrize('mutation', ['replace', 'remove'])
def test_source_mutation_during_inference_discards_findings(workbench, capsys, monkeypatch, mutation):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            source, _, body = await comparison(client)
            corpus = workbench.state.local_knowledge

            async def chat(_request):
                if mutation == 'replace':
                    corpus.register(corpus.owner, source['label'], b'Changed rating.', 'text/plain',
                                    source_id=source['source_id'], revision=source['revision'])
                else:
                    corpus.remove(corpus.owner, source['source_id'], source['revision'])
                return ChatResponse(json.dumps({'findings': [proposal()]}), MODEL, 'ollama')

            mock_chat(workbench, monkeypatch, chat)
            response = await client.post(PATH, json=body)
            assert response.status_code == 409 and 'findings' not in response.json()

    run_offline(exercise())


def test_concurrent_request_timeout_and_cancellation_release_the_local_slot(workbench, capsys, monkeypatch):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            _, _, body = await comparison(client)
            entered, cancelled = asyncio.Event(), asyncio.Event()

            async def waiting(_request):
                entered.set()
                try:
                    await asyncio.sleep(60)
                finally:
                    cancelled.set()

            mock_chat(workbench, monkeypatch, waiting)
            pending = asyncio.create_task(client.post(PATH, json=body))
            await entered.wait()
            busy = await client.post(PATH, json=body)
            assert busy.status_code == 409 and busy.headers['x-error-code'] == 'CONSISTENCY_BUSY'
            pending.cancel()
            with pytest.raises(asyncio.CancelledError):
                await pending
            assert cancelled.is_set()

            async def timeout(_request):
                raise RuntimeError(MODEL_TIMEOUT_MESSAGE)

            mock_chat(workbench, monkeypatch, timeout)
            failed = await client.post(PATH, json=body)
            assert failed.status_code == 504 and failed.headers['x-error-code'] == 'MODEL_TIMEOUT'
            assert not workbench.state.consistency_analysis_lock.locked()

    run_offline(exercise())


def test_utf8_excerpt_limit_rejects_without_truncating():
    refs = [{'source_id': char * 32, 'revision': 1, 'digest': char * 64, 'passage': 0,
             'excerpt_digest': char * 64} for char in ('a', 'b')]
    body = ConsistencyAnalysis.model_validate({'model': 'ollama/example', 'entries': [
        {'entry_id': 1, 'topic': 'Topic', 'category': 'Other', 'references': refs},
    ]})
    synthetic = [{'citation': {'excerpt': 'é' * 751}}, {'citation': {'excerpt': 'small excerpt'}}]
    with pytest.raises(ConsistencyLimit):
        consistency_request(body.entries, synthetic, 'example')
