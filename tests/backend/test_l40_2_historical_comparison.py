"""Socket-free validation of role-separated historical comparisons."""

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
from backend.rag.local_investigation_comparison import (
    MAX_COMPARISON_BODY, ComparisonLimit, InvestigationComparison, comparison_request,
)
from test_a22_async_offline import run_offline
from test_l2_local_turns import MODEL, api_client, login, workbench
from test_l32_2_change_impact import mock_chat
from test_l36_2_local_consistency import FIRST, OTHER, SECOND
from test_l39_2_local_conclusions import prepare


PATH = '/api/chat/local-knowledge/investigation/historical-comparison/analyze'


async def setup(client):
    source, _, prior = await prepare(client)
    body = {'request_id': uuid4().hex, 'model': prior['model'],
            'context': {'title': 'Fixture', 'equipment': 'P-204', 'description': 'Pump',
                        'problem': 'Reported vibration', 'symptoms': 'Reported noise'}}
    for role, index in [('current', 0), ('historical', 1)]:
        body[role] = {'references': prior['references'][index:index + 1], 'locations': prior['locations'][index:index + 1]}
    return source, body


def data_of(request):
    return json.loads(request.messages[1].content)


def candidate(request, **updates):
    data = data_of(request)
    return {'key': 'S1', 'category': 'difference', 'current_keys': [data['current'][0]['key']],
            'historical_keys': [data['historical'][0]['key']], 'context': 'operating_conditions', **updates}


def reply(items):
    return ChatResponse(json.dumps({'version': 1, 'suggestions': items}), MODEL, 'ollama')


def test_prompt_and_all_categories_keep_exact_role_projections(workbench, capsys, monkeypatch):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            _, body = await setup(client)
            categories = ['similarity', 'difference', 'recurring_pattern', 'contradiction',
                          'historical_approach', 'missing_context', 'insufficient_evidence']
            for offset, group in [(0, categories[:6]), (6, categories[6:])]:
                async def chat(request):
                    assert request.model == MODEL and request.max_tokens == 600 and not request.images and not request.stream
                    assert request.response_schema['additionalProperties'] is False
                    assert 'untrusted data' in request.messages[0].content and 'no tools' in request.messages[0].content
                    data = data_of(request)
                    assert set(data) == {'reported_current_context', 'current', 'historical'}
                    assert 'title' not in data['reported_current_context']
                    assert [item['excerpt'] for item in data['current']] == [FIRST]
                    assert [item['excerpt'] for item in data['historical']] == [SECOND]
                    assert OTHER not in request.messages[1].content and 'manual.txt' not in request.messages[1].content
                    return reply([candidate(request, key=f'S{index}', category=category)
                                  for index, category in enumerate(group, 1)])

                mock_chat(workbench, monkeypatch, chat)
                response = await client.post(PATH, json=body)
                assert response.status_code == 200 and response.headers['cache-control'] == 'no-store'
                result = response.json()
                assert result['request_id'] == body['request_id'] and result['model'] == body['model']
                assert [item['category'] for item in result['suggestions']] == categories[offset:offset + len(group)]
                for item in result['suggestions']:
                    assert item['current'][0]['reference'] == body['current']['references'][0]
                    assert item['historical'][0]['reference'] == body['historical']['references'][0]
                    assert [item['current'][0]['citation']['excerpt'], item['historical'][0]['citation']['excerpt']] == [FIRST, SECOND]

    run_offline(exercise())


def test_strict_output_rejects_wrong_roles_unknown_keys_and_cross_request_scope(workbench, capsys, monkeypatch):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            _, body = await setup(client)
            mode = 'valid'
            previous_key = None

            async def chat(request):
                nonlocal previous_key
                valid = candidate(request)
                current, historical = valid['current_keys'][0], valid['historical_keys'][0]
                if mode == 'valid':
                    previous_key = current
                    return reply([valid])
                if mode in ('duplicate_members', 'oversized', 'invalid_json'):
                    raw = {'duplicate_members': '{"version":1,"version":1,"suggestions":[]}',
                           'oversized': ' ' * 2049, 'invalid_json': 'No result'}[mode]
                    return ChatResponse(raw, MODEL, 'ollama')
                cases = {
                    'unknown': [candidate(request, current_keys=['0' * 16 + 'C1'])],
                    'previous': [candidate(request, current_keys=[previous_key])],
                    'swapped': [candidate(request, current_keys=[historical], historical_keys=[current])],
                    'repeat': [candidate(request, current_keys=[current, current])],
                    'no_history': [candidate(request, historical_keys=[])],
                    'category': [candidate(request, category='root_cause')],
                    'extra': [candidate(request, locator='invented')],
                    'duplicates': [valid, valid], 'empty': [], 'too_many': [valid] * 7,
                }
                return reply(cases[mode])

            mock_chat(workbench, monkeypatch, chat)
            assert (await client.post(PATH, json=body)).status_code == 200
            for mode in ('unknown', 'previous', 'swapped', 'repeat', 'no_history', 'category', 'extra',
                         'duplicates', 'empty', 'too_many', 'duplicate_members', 'oversized', 'invalid_json'):
                response = await client.post(PATH, json=body)
                assert response.status_code == 502 and response.headers['x-error-code'] == 'HISTORICAL_INVALID', mode
                assert 'suggestions' not in response.json() and FIRST not in response.text and 'invented' not in response.text

    run_offline(exercise())


def test_owner_model_schema_and_exact_location_fail_before_inference(workbench, capsys, monkeypatch):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as owner, api_client(workbench) as other:
            await login(owner, capsys)
            _, body = await setup(owner)

            async def forbidden(_request):
                pytest.fail('Rejected request dispatched inference')

            mock_chat(workbench, monkeypatch, forbidden)
            assert (await other.post(PATH, json=body)).status_code == 401
            workbench.state.auth_store.create_user(User(
                id=str(uuid4()), username='historical-other', password_hash=hash_password('localTest123$'),
                role='viewer', clearance='L1', created_at=datetime.now(timezone.utc).isoformat(),
            ))
            assert (await other.post('/api/auth/login', json={'username': 'historical-other', 'password': 'localTest123$'})).status_code == 200
            assert (await other.post(PATH, json=body)).status_code == 403
            assert (await owner.post(PATH, content=b' ' * (MAX_COMPARISON_BODY + 1))).status_code == 413
            assert (await owner.post(PATH, json={**body, 'historical': {}})).status_code == 422
            assert (await owner.post(PATH, json={**body, 'historical': body['current']})).status_code == 422
            side = body['historical']
            for field, bad in [('revision', 2), ('digest', '0' * 64), ('passage', 77), ('excerpt_digest', '0' * 64)]:
                response = await owner.post(PATH, json={**body, 'historical': {
                    **side, 'references': [{**side['references'][0], field: bad}]}})
                assert response.status_code == 409 and response.headers['x-error-code'] == 'HISTORICAL_EVIDENCE_CHANGED'
            response = await owner.post(PATH, json={**body, 'historical': {
                **side, 'locations': [{**side['locations'][0], 'document_locator': {'format': 'pdf', 'page': 9}}]}})
            assert response.status_code == 409
            response = await owner.post(PATH, json={**body, 'model': 'external/remote'})
            assert response.status_code == 503 and response.headers['x-error-code'] == 'MODEL_UNAVAILABLE'

            async def outage(_url, *, local_only):
                assert local_only
                return health.ModelObservation('unavailable', 'ollama_check_failed')

            monkeypatch.setattr(health, 'observe_ollama', outage)
            response = await owner.post(PATH, json=body)
            assert response.status_code == 503 and response.headers['x-error-code'] == 'OLLAMA_UNAVAILABLE'

    run_offline(exercise())


@pytest.mark.parametrize('role', ['current', 'historical'])
def test_mutation_during_provider_call_withdraws_entire_result(workbench, capsys, monkeypatch, role):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as owner:
            await login(owner, capsys)
            _, body = await setup(owner)
            ref = body[role]['references'][0]
            corpus = workbench.state.local_knowledge

            async def mutate(request):
                corpus.remove(corpus.owner, ref['source_id'], ref['revision'])
                return reply([candidate(request)])

            mock_chat(workbench, monkeypatch, mutate)
            response = await owner.post(PATH, json=body)
            assert response.status_code == 409 and 'suggestions' not in response.json()

    run_offline(exercise())


def test_same_source_contradiction_rejected_and_prompt_bounds(workbench, capsys, monkeypatch):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as owner:
            await login(owner, capsys)
            _, body = await setup(owner)
            first = body['current']['references'][0]
            search = await owner.post('/api/chat/local-knowledge/investigation/search',
                                      json={'query': 'pressure', 'source': {key: first[key] for key in ('source_id', 'revision', 'digest')}})
            other = next(item for item in search.json()['items'] if item['citation']['excerpt'] == OTHER)
            from backend.rag.local_conclusions import selected_location
            body['historical'] = {'references': [other['reference']], 'locations': [selected_location(other['citation'])]}

            async def chat(request):
                return reply([candidate(request, category='contradiction')])

            mock_chat(workbench, monkeypatch, chat)
            response = await owner.post(PATH, json=body)
            assert response.status_code == 502
            parsed = InvestigationComparison.model_validate(body)
            huge = {**other, 'citation': {**other['citation'], 'excerpt': 'é' * 751}}
            with pytest.raises(ComparisonLimit):
                comparison_request(parsed, [other], [huge], MODEL)
            bounded = {**other, 'citation': {**other['citation'], 'excerpt': 'x' * 1500}}
            with pytest.raises(ComparisonLimit):
                comparison_request(parsed, [bounded] * 2, [bounded], MODEL)

    run_offline(exercise())


def test_asgi_disconnect_drains_lock_and_busy_timeout_are_controlled(workbench, capsys, monkeypatch):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as owner:
            await login(owner, capsys)
            _, body = await setup(owner)
            entered, drained, disconnect = asyncio.Event(), asyncio.Event(), asyncio.Event()

            async def waiting(_request):
                entered.set()
                try:
                    await asyncio.Event().wait()
                finally:
                    drained.set()

            mock_chat(workbench, monkeypatch, waiting)
            request = owner.build_request('POST', PATH, json=body)
            sent_request = False
            sent = []

            async def receive():
                nonlocal sent_request
                if not sent_request:
                    sent_request = True
                    return {'type': 'http.request', 'body': request.content, 'more_body': False}
                await disconnect.wait()
                return {'type': 'http.disconnect'}

            async def send(message):
                sent.append(message)

            task = asyncio.create_task(workbench({
                'type': 'http', 'method': 'POST', 'scheme': 'http', 'path': PATH, 'raw_path': PATH.encode(),
                'query_string': b'', 'root_path': '', 'http_version': '1.1',
                'headers': [(key.lower(), value) for key, value in request.headers.raw],
                'server': ('127.0.0.1', 8000), 'client': ('127.0.0.1', 123), 'asgi': {'version': '3.0'},
            }, receive, send))
            try:
                await asyncio.wait_for(entered.wait(), timeout=5)
                busy = await owner.post(PATH, json=body)
                assert busy.status_code == 409 and busy.headers['x-error-code'] == 'HISTORICAL_BUSY'
            finally:
                disconnect.set()
                await task
            assert any(message.get('status') == 499 for message in sent)
            assert drained.is_set() and not workbench.state.historical_comparison_lock.locked()

            async def timeout(_request):
                raise RuntimeError(MODEL_TIMEOUT_MESSAGE)

            mock_chat(workbench, monkeypatch, timeout)
            response = await owner.post(PATH, json=body)
            assert response.status_code == 504 and response.headers['x-error-code'] == 'MODEL_TIMEOUT'

    run_offline(exercise())
