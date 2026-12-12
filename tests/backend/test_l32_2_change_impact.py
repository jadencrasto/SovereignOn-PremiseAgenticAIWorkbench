"""Offline local ASGI coverage for comparison interpretation."""

import asyncio
import json
from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException

from backend.api.local_chat import _wait_for_interpretation
from backend.auth.models import User
from backend.auth.security import hash_password
from backend.health import routes as health
from backend.models.base import ChatResponse
from backend.models.ollama_provider import MODEL_TIMEOUT_MESSAGE
from test_a22_async_offline import run_offline
from test_l2_local_turns import api_client, login, MODEL, workbench
from test_l32_1_local_comparison import PATH, ref, register


INTERPRET = PATH + '/interpret'


async def comparison(client, before=b'REQ-17: Do not exceed -2.50 bar.', after=b'REQ-17: Do not exceed -2.5 psi.'):
    first = await register(client, 'first.txt', before)
    second = await register(client, 'second.txt', after)
    pair = {'first': ref(first), 'second': ref(second)}
    response = await client.post(PATH, json=pair)
    assert response.status_code == 200
    result = response.json()
    return {**pair, 'comparison_id': result['comparison_id'], 'change_id': result['changes'][0]['id'],
            'model': f'ollama/{MODEL}'}, result


def proposal(**fields):
    return {'change_id': 'change-1', 'topic': 'limit', 'evidence': ['first:1', 'second:1'], **fields}


def mock_chat(workbench, monkeypatch, callback):
    provider = workbench.state.model_router.get_provider('ollama')
    monkeypatch.setattr(provider, 'chat', callback)


def test_selected_configured_model_and_exact_comparison_grounding(workbench, capsys, monkeypatch):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            body, compared = await comparison(client)
            selected = 'fixture-review:7b'
            monkeypatch.setitem(workbench.state.model_router._config['models'], f'ollama/{selected}', {'capabilities': ['chat']})

            async def inventory(_target, *, local_only):
                assert local_only
                return health.ModelObservation('available', 'inventory_observed', (selected,), ((selected, 'a' * 64),))

            async def chat(request):
                assert request.model == selected and request.response_schema['additionalProperties'] is False
                data = json.loads(request.messages[1].content)
                assert data == {'change_id': 'change-1', 'kind': 'modified', 'evidence': {
                    'first:1': compared['changes'][0]['first'][0]['text'],
                    'second:1': compared['changes'][0]['second'][0]['text'],
                }}
                assert data['evidence']['first:1'] == 'REQ-17: Do not exceed -2.50 bar.'
                assert data['evidence']['second:1'] == 'REQ-17: Do not exceed -2.5 psi.'
                return ChatResponse(json.dumps(proposal()), selected, 'ollama')

            monkeypatch.setattr(health, 'observe_ollama', inventory)
            mock_chat(workbench, monkeypatch, chat)
            response = await client.post(INTERPRET, json={**body, 'model': f'ollama/{selected}'})
            assert response.status_code == 200 and response.headers['cache-control'] == 'no-store'
            data = response.json()
            assert data['comparison_id'] == compared['comparison_id'] and data['model'] == f'ollama/{selected}'
            assert data['interpretation']['classification'] == 'review_recommended'
            assert data['interpretation']['evidence'] == [{'side': 'first', 'line': 1}, {'side': 'second', 'line': 1}]
            assert (await client.post(PATH, json={key: body[key] for key in ('first', 'second')})).json() == compared

    run_offline(exercise())


@pytest.mark.parametrize('output', [
    'not JSON',
    json.dumps(proposal(change_id='change-2')),
    json.dumps(proposal(evidence=['first:5', 'second:1'])),
    json.dumps(proposal(evidence=['first:1'])),
    json.dumps(proposal(explanation='The incident has already happened.')),
])
def test_rejects_malformed_fabricated_or_freeform_proposals(workbench, capsys, monkeypatch, output):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            body, _ = await comparison(client)

            async def chat(_request):
                return ChatResponse(output, MODEL, 'ollama')

            mock_chat(workbench, monkeypatch, chat)
            response = await client.post(INTERPRET, json=body)
            assert response.status_code == 502 and response.headers['X-Error-Code'] == 'IMPACT_INVALID'
            assert 'interpretation' not in response.json() and 'incident' not in response.text

    run_offline(exercise())


def test_missing_context_and_unsupported_topic_are_reported_as_uncertain(workbench, capsys, monkeypatch):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            body, _ = await comparison(client, before=b'Appendix A.', after=b'Appendix B.')

            async def chat(_request):
                return ChatResponse(json.dumps(proposal(topic='safety')), MODEL, 'ollama')

            mock_chat(workbench, monkeypatch, chat)
            response = await client.post(INTERPRET, json=body)
            assert response.status_code == 200
            assert response.json()['interpretation']['classification'] == 'context_needed'
            assert 'cannot be determined' in response.json()['interpretation']['explanation']

    run_offline(exercise())


def test_no_external_fallback_and_distinct_failures_preserve_comparison(workbench, capsys, monkeypatch):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            body, compared = await comparison(client)
            calls = []
            error = MODEL_TIMEOUT_MESSAGE

            async def chat(request):
                calls.append(request.model)
                raise RuntimeError(error)

            mock_chat(workbench, monkeypatch, chat)
            for missing in ('external/remote', 'ollama/absent:7b'):
                unavailable = await client.post(INTERPRET, json={**body, 'model': missing})
                assert unavailable.status_code == 503 and unavailable.headers['X-Error-Code'] == 'MODEL_UNAVAILABLE'
            assert calls == []
            timeout = await client.post(INTERPRET, json=body)
            assert timeout.status_code == 504 and timeout.headers['X-Error-Code'] == 'MODEL_TIMEOUT'
            error = 'private provider detail'
            failure = await client.post(INTERPRET, json=body)
            assert failure.status_code == 502 and 'private' not in failure.text
            assert calls == [MODEL, MODEL]
            assert (await client.post(PATH, json={key: body[key] for key in ('first', 'second')})).json() == compared

    run_offline(exercise())


@pytest.mark.parametrize('mutation', ['replace', 'remove'])
def test_detects_source_changes_after_inference_and_rejects_old_comparison(workbench, capsys, monkeypatch, mutation):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            body, _ = await comparison(client)
            corpus = workbench.state.local_knowledge
            calls = []

            async def chat(_request):
                calls.append(1)
                first = body['first']
                if mutation == 'replace':
                    corpus.register(corpus.owner, 'first.txt', b'New text.', 'text/plain',
                                    source_id=first['source_id'], revision=first['revision'])
                else:
                    corpus.remove(corpus.owner, first['source_id'], first['revision'])
                return ChatResponse(json.dumps(proposal()), MODEL, 'ollama')

            mock_chat(workbench, monkeypatch, chat)
            wrong_change = await client.post(INTERPRET, json={**body, 'change_id': 'change-2'})
            assert wrong_change.status_code == 422
            stale = await client.post(INTERPRET, json=body)
            assert stale.status_code == 409 and 'interpretation' not in stale.json()
            assert (await client.post(INTERPRET, json=body)).status_code == (409 if mutation == 'replace' else 404)
            if mutation == 'replace':
                current = next(source for source in corpus.status(corpus.owner)['sources']
                               if source['source_id'] == body['first']['source_id'])
                assert (await client.post(INTERPRET, json={**body, 'first': ref(current)})).status_code == 409
            assert calls == [1]

    run_offline(exercise())


def test_interpretation_requires_the_comparison_owner(workbench, capsys):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as owner, api_client(workbench) as outsider:
            await login(owner, capsys)
            body, _ = await comparison(owner)
            assert (await outsider.post(INTERPRET, json=body)).status_code == 401
            workbench.state.auth_store.create_user(User(
                id=str(uuid4()), username='review-other', password_hash=hash_password('localTest123$'),
                role='viewer', clearance='L1', created_at=datetime.now(timezone.utc).isoformat(),
            ))
            assert (await outsider.post('/api/auth/login', json={
                'username': 'review-other', 'password': 'localTest123$',
            })).status_code == 200
            denied = await outsider.post(INTERPRET, json=body)
            assert denied.status_code == 403 and 'REQ-17' not in denied.text

    run_offline(exercise())


def test_client_disconnect_cancels_and_drains_inference():
    async def exercise():
        started = asyncio.Event()
        stopped = asyncio.Event()

        async def provider():
            started.set()
            try:
                await asyncio.Future()
            finally:
                stopped.set()

        async def receive():
            await started.wait()
            return {'type': 'http.disconnect'}

        with pytest.raises(HTTPException) as error:
            await _wait_for_interpretation(SimpleNamespace(receive=receive), provider(), 10)
        assert error.value.status_code == 499 and stopped.is_set()

    run_offline(exercise())
