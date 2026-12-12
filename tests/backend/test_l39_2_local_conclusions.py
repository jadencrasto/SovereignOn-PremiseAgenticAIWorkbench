"""Socket-free tests for local investigation conclusion suggestions."""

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
from backend.rag.local_conclusions import MAX_CONCLUSION_BODY, selected_location
from test_a22_async_offline import run_offline
from test_l2_local_turns import MODEL, api_client, login, workbench
from test_l32_2_change_impact import mock_chat
from test_l36_2_local_consistency import FIRST, OTHER, SECOND, comparison


PATH = '/api/chat/local-knowledge/investigation/conclusions/analyze'


async def prepare(client):
    source, refs, _ = await comparison(client)
    rows = [refs[FIRST], refs[SECOND]]
    reply = await client.post('/api/chat/local-knowledge/investigation/evidence', json={'references': rows})
    items = reply.json()['items']
    return source, refs, {'request_id': uuid4().hex, 'model': f'ollama/{MODEL}',
                          'context': {'title': 'Fixture', 'problem': 'Reported vibration', 'unknowns': 'No record supplied'},
                          'references': rows, 'locations': [selected_location(item['citation']) for item in items]}


def model_payload(request):
    return json.loads(request.messages[1].content)


def candidate(category, evidence=(), **updates):
    return {'key': 'S1', 'category': category, 'evidence': list(evidence), 'uncertainty': 'tentative', **updates}


def response(items):
    return ChatResponse(json.dumps({'version': 1, 'suggestions': items}), MODEL, 'ollama')


def test_all_categories_and_canonical_output(workbench, capsys, monkeypatch):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            _, refs, body = await prepare(client)

            async def chat(request):
                assert request.model == MODEL and request.max_tokens == 600 and request.temperature == 0
                assert request.response_schema['additionalProperties'] is False and not request.images and not request.stream
                assert 'untrusted data' in request.messages[0].content and 'no tools' in request.messages[0].content
                payload = model_payload(request)
                assert [item['excerpt'] for item in payload['evidence']] == [FIRST, SECOND]
                assert [item['text'] for item in payload['reported']] == ['Reported vibration', 'No record supplied']
                assert OTHER not in request.messages[1].content and refs[FIRST]['source_id'] not in request.messages[1].content
                first, second = (item['key'] for item in payload['evidence'])
                return response([
                    candidate('observation', context_key=payload['reported'][0]['key']),
                    candidate('finding', [first], key='S2'),
                    candidate('hypothesis', key='S3', clarification='conditions'),
                    candidate('contradiction', [first, second], key='S4'),
                    candidate('missing_information', key='S5', clarification='measurement'),
                    candidate('action', [second], key='S6', clarification='records', priority='Normal', role='Records reviewer'),
                ])

            mock_chat(workbench, monkeypatch, chat)
            reply = await client.post(PATH, json=body)
            assert reply.status_code == 200 and reply.headers['cache-control'] == 'no-store'
            result = reply.json()
            assert result['request_id'] == body['request_id'] and result['model'] == body['model']
            assert len(result['suggestions']) == 6 and result['suggestions'][0]['origin'] == 'User-reported'
            evidence = result['suggestions'][3]['evidence']
            assert [item['reference'] for item in evidence] == body['references']
            assert [item['citation']['excerpt'] for item in evidence] == [FIRST, SECOND]

    run_offline(exercise())


def test_strict_schema_scope_and_entire_result_rejection(workbench, capsys, monkeypatch):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            _, refs, body = await prepare(client)
            body['references'] = [refs[FIRST], refs[OTHER], refs[SECOND]]
            reply = await client.post('/api/chat/local-knowledge/investigation/evidence', json={'references': body['references']})
            body['locations'] = [selected_location(item['citation']) for item in reply.json()['items']]
            old_key = None
            mode = 'valid'

            async def chat(request):
                nonlocal old_key
                first, same_source, other = (item['key'] for item in model_payload(request)['evidence'])
                valid = candidate('finding', [first])
                if mode == 'valid':
                    old_key = first
                    return response([valid])
                if mode in ('duplicate_json', 'oversize'):
                    raw = '{"version":1,"version":1,"suggestions":[]}' if mode == 'duplicate_json' else ' ' * 2049
                    return ChatResponse(raw, MODEL, 'ollama')
                cases = {
                    'old_key': [candidate('finding', [old_key])], 'unknown_key': [candidate('finding', ['0' * 16 + 'E1'])],
                    'duplicate_ref': [candidate('finding', [first, first])],
                    'same_document': [candidate('contradiction', [first, same_source])],
                    'missing_evidence': [candidate('finding')], 'excerpt': [{**valid, 'excerpt': 'invented'}],
                    'locator': [{**valid, 'locator': 'invented'}], 'status': [{**valid, 'status': 'Completed'}],
                    'action': [candidate('action', [other], priority='High')], 'no_items': [],
                    'duplicate_key': [valid, valid], 'too_many': [valid] * 7,
                    'unknown_context': [candidate('observation', context_key='unknown')],
                }
                return response(cases[mode])

            mock_chat(workbench, monkeypatch, chat)
            assert (await client.post(PATH, json=body)).status_code == 200
            for mode in ('old_key', 'unknown_key', 'duplicate_ref', 'same_document', 'missing_evidence', 'excerpt', 'locator',
                         'status', 'action', 'no_items', 'duplicate_key', 'too_many', 'unknown_context', 'duplicate_json', 'oversize'):
                reply = await client.post(PATH, json=body)
                assert reply.status_code == 502 and reply.headers['x-error-code'] == 'CONCLUSION_INVALID', mode
                assert FIRST not in reply.text and 'invented' not in reply.text and 'suggestions' not in reply.json()

    run_offline(exercise())


def test_request_gates_prevent_provider_dispatch(workbench, capsys, monkeypatch):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client, api_client(workbench) as other:
            await login(client, capsys)
            _, refs, body = await prepare(client)
            assert (await other.post(PATH, json=body)).status_code == 401
            workbench.state.auth_store.create_user(User(
                id=str(uuid4()), username='conclusion-other', password_hash=hash_password('localTest123$'),
                role='viewer', clearance='L1', created_at=datetime.now(timezone.utc).isoformat(),
            ))
            assert (await other.post('/api/auth/login', json={'username': 'conclusion-other', 'password': 'localTest123$'})).status_code == 200
            assert (await other.post(PATH, json=body)).status_code == 403

            async def forbidden(_request):
                pytest.fail('Rejected request dispatched inference')

            mock_chat(workbench, monkeypatch, forbidden)
            assert (await client.post(PATH, content=b' ' * (MAX_CONCLUSION_BODY + 1))).status_code == 413
            assert (await client.post(PATH, content=b'{')).status_code == 422
            for extra in ('template', 'comparison', 'history'):
                assert (await client.post(PATH, json={**body, 'context': {**body['context'], extra: 'unselected'}})).status_code == 422
            assert (await client.post(PATH, json={**body, 'references': [refs[FIRST]] * 2})).status_code == 422
            assert (await client.post(PATH, json={**body, 'references': [refs[FIRST]] * 7})).status_code == 422
            for field, value in [('revision', 2), ('digest', '0' * 64), ('excerpt_digest', '0' * 64), ('passage', 100)]:
                assert (await client.post(PATH, json={**body, 'references': [{**refs[FIRST], field: value}],
                                                     'locations': body['locations'][:1]})).status_code == 409
            invalid_locations = [{**body['locations'][0], 'line': 99}, body['locations'][1]]
            assert (await client.post(PATH, json={**body, 'locations': invalid_locations})).status_code == 409
            reply = await client.post(PATH, json={**body, 'model': 'external/remote'})
            assert reply.status_code == 503 and reply.headers['x-error-code'] == 'MODEL_UNAVAILABLE'

            async def outage(_url, *, local_only):
                assert local_only
                return health.ModelObservation('unavailable', 'ollama_check_failed')

            monkeypatch.setattr(health, 'observe_ollama', outage)
            reply = await client.post(PATH, json=body)
            assert reply.status_code == 503 and reply.headers['x-error-code'] == 'OLLAMA_UNAVAILABLE'

    run_offline(exercise())


@pytest.mark.parametrize('mutation', ['replace', 'remove'])
def test_changes_during_inference_reject_result(workbench, capsys, monkeypatch, mutation):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            source, _, body = await prepare(client)
            corpus = workbench.state.local_knowledge

            async def mutate(request):
                if mutation == 'replace':
                    corpus.register(corpus.owner, source['label'], b'Fixture replacement.', 'text/plain',
                                    source_id=source['source_id'], revision=source['revision'])
                else:
                    corpus.remove(corpus.owner, source['source_id'], source['revision'])
                return response([candidate('finding', [model_payload(request)['evidence'][0]['key']])])

            mock_chat(workbench, monkeypatch, mutate)
            assert (await client.post(PATH, json=body)).status_code == 409

    run_offline(exercise())


def test_overlap_cancellation_and_timeout(workbench, capsys, monkeypatch):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            _, _, body = await prepare(client)
            entered, drained = asyncio.Event(), asyncio.Event()

            async def wait(_request):
                entered.set()
                try:
                    await asyncio.Event().wait()
                finally:
                    drained.set()

            mock_chat(workbench, monkeypatch, wait)
            pending = asyncio.create_task(client.post(PATH, json=body))
            await asyncio.wait_for(entered.wait(), timeout=5)
            busy = await client.post(PATH, json=body)
            assert busy.status_code == 409 and busy.headers['x-error-code'] == 'CONCLUSION_BUSY'
            pending.cancel()
            with pytest.raises(asyncio.CancelledError):
                await pending
            assert drained.is_set() and not workbench.state.conclusion_analysis_lock.locked()

            async def timeout(_request):
                raise RuntimeError(MODEL_TIMEOUT_MESSAGE)

            mock_chat(workbench, monkeypatch, timeout)
            reply = await client.post(PATH, json=body)
            assert reply.status_code == 504 and reply.headers['x-error-code'] == 'MODEL_TIMEOUT'

    run_offline(exercise())

def test_http_disconnect_drains_ollama_and_releases_lock(workbench, capsys, monkeypatch):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as owner:
            await login(owner, capsys)
            _, _, body = await prepare(owner)
            entered, drained = asyncio.Event(), asyncio.Event()

            async def wait(_request):
                entered.set()
                try:
                    await asyncio.Event().wait()
                finally:
                    drained.set()

            mock_chat(workbench, monkeypatch, wait)
            request = owner.build_request('POST', PATH, json=body)
            sent_request = False
            sent = []

            async def receive():
                nonlocal sent_request
                if not sent_request:
                    sent_request = True
                    return {'type': 'http.request', 'body': request.content, 'more_body': False}
                await asyncio.wait_for(entered.wait(), timeout=5)
                return {'type': 'http.disconnect'}

            async def send(message):
                sent.append(message)

            await workbench({
                'type': 'http', 'method': 'POST', 'scheme': 'http', 'path': PATH, 'raw_path': PATH.encode(),
                'query_string': b'', 'root_path': '', 'http_version': '1.1',
                'headers': [(key.lower(), value) for key, value in request.headers.raw],
                'server': ('127.0.0.1', 8000), 'client': ('127.0.0.1', 123), 'asgi': {'version': '3.0'},
            }, receive, send)
            assert any(message.get('status') == 499 for message in sent), sent
            assert drained.is_set() and not workbench.state.conclusion_analysis_lock.locked()

    run_offline(exercise())
