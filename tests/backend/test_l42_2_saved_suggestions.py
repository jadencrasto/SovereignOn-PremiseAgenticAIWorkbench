"""Offline saved AI analysis, review, adoption, and migration coverage."""

import asyncio
import sqlite3
from contextlib import closing
from types import SimpleNamespace
from uuid import uuid4

import pytest

from backend import local_history, local_investigation_suggestions
from backend.agent.sqlite_transaction import immediate_transaction
from backend.health import routes as health
from backend.local_dev import new_viewer
from backend.local_investigation_plan import ActionMutation, InvestigationPlanStore
from backend.local_investigation_schema import V5_OBJECTS
from backend.local_investigations import InvestigationContent
from backend.models.base import ChatResponse
from backend.models.ollama_provider import MODEL_TIMEOUT_MESSAGE
from backend.rag.local_conclusions import MAX_CONCLUSION_BODY
from test_a22_async_offline import run_offline
from test_l2_local_turns import MODEL, api_client, login
from test_l3_durable_history import durable_environment
from test_l32_2_change_impact import mock_chat
from test_l39_2_local_conclusions import candidate, model_payload, response
from test_l41_1_investigations import CONTENT, PATH
from test_l41_2_investigation_evidence import attach, change as change_evidence, evidence_fixture

SELECTION = f'ollama/{MODEL}'


async def prepare(client, *, historical=False):
    uri, authored = await evidence_fixture(client)
    assert (await attach(client, uri, authored, 1, 'current')).status_code == 201
    if historical:
        assert (await attach(client, uri, authored, 2, 'historical')).status_code == 201
    evidence = (await client.get(uri + '/evidence')).json()['items']
    version = 3 if historical else 2
    body = {'expected_version': version, 'request_id': uuid4().hex, 'model': SELECTION,
            'current': [{'id': evidence[0]['id'], 'version': evidence[0]['version']}]}
    return uri, evidence, body


async def history(client, uri, version):
    reply = await client.get(uri + '/suggestions', params={'expected_version': version})
    assert reply.status_code == 200, reply.text
    return reply.json()


async def change(client, uri, version, target, operation, **fields):
    return await client.post(f"{uri}/suggestions/{target['id']}/{operation}", json={
        'expected_version': version, 'expected_suggestion_version': target['version'], 'model': SELECTION, **fields,
    })


def suggestions(request):
    key, = [item['key'] for item in model_payload(request)['evidence']]
    return response([candidate('finding', [key]), candidate('action', [key], key='S2', clarification='records',
                                                            priority='High', role='Records reviewer')])


def test_v4_additive_migration_rolls_back_and_preserves_plan(durable_environment, monkeypatch):
    root, _ = durable_environment
    viewer, _ = new_viewer()
    retention = SimpleNamespace(root=root, ensure_root=lambda: root.mkdir(exist_ok=True))
    database = local_history.LocalHistoryStore(retention, viewer).path
    store = InvestigationPlanStore(database)
    original = store.create(viewer.id, InvestigationContent.model_validate(CONTENT))
    created = store.mutate(viewer.id, original.id, ActionMutation.model_validate({
        'expected_version': 1, 'operation': 'create',
        'content': {'description': 'Collect records', 'rationale': 'Confirm dates', 'role': 'Investigator'},
    }), [])
    report_id = store.snapshot(viewer.id, original.id, 2, 'report', {'content': CONTENT, 'evidence': []})
    with closing(sqlite3.connect(database)) as conn, conn:
        conn.execute('DROP TABLE investigation_final_reports')
        conn.execute('DROP INDEX idx_investigation_snapshots_owner_id')
        conn.execute('DROP TABLE investigation_suggestions')
        conn.execute('DROP TABLE investigation_suggestion_analyses')
        conn.execute('PRAGMA user_version=4')
        old_events = conn.execute('SELECT * FROM investigation_events').fetchall()
    initialize = local_history.initialize_suggestions

    def fail(conn):
        initialize(conn)
        raise RuntimeError('synthetic v5 migration failure')

    monkeypatch.setattr(local_history, 'initialize_suggestions', fail)
    with pytest.raises(RuntimeError, match='synthetic'):
        local_history.LocalHistoryStore(retention, viewer)
    with closing(sqlite3.connect(database)) as conn:
        assert conn.execute('PRAGMA user_version').fetchone() == (4,)
        assert not set(conn.execute('SELECT type,name FROM sqlite_schema')) & V5_OBJECTS
    monkeypatch.setattr(local_history, 'initialize_suggestions', initialize)
    local_history.LocalHistoryStore(retention, viewer)
    local_history.LocalHistoryStore(retention, viewer)
    assert store.plan(viewer.id, original.id, 2, [])['actions'][0]['id'] == created['id']
    assert store.get_snapshot(viewer.id, original.id, report_id)['current']
    with closing(sqlite3.connect(database)) as conn, conn:
        assert conn.execute('PRAGMA user_version').fetchone() == (6,)
        assert conn.execute('PRAGMA foreign_key_check').fetchall() == []
        assert conn.execute('SELECT * FROM investigation_events').fetchall() == old_events
        assert conn.execute('SELECT * FROM investigation_suggestions').fetchall() == []
        conn.execute('DROP INDEX idx_investigation_suggestion_history')
        conn.execute('CREATE INDEX idx_investigation_suggestion_history ON investigation_suggestion_analyses(state)')
    with pytest.raises(RuntimeError, match='unexpected investigation suggestion layout'):
        local_history.LocalHistoryStore(retention, viewer)


def test_saved_analysis_review_adopts_both_record_types_atomically(durable_environment, capsys, monkeypatch):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client:
            await login(client, capsys)
            uri, evidence, body = await prepare(client)
            snapshot = (await client.post(uri + '/report-snapshots', json={'expected_version': 2})).json()

            async def chat(request):
                assert request.model == MODEL and request.max_tokens == 600 and request.temperature == 0
                assert request.response_schema['additionalProperties'] is False and not request.images
                assert 'untrusted data' in request.messages[0].content
                payload = model_payload(request)
                assert [item['excerpt'] for item in payload['evidence']] == [evidence[0]['proof']['citation']['excerpt']]
                assert any(item['text'] == CONTENT['problem'] for item in payload['reported'])
                assert CONTENT['template']['id'] not in request.messages[1].content
                assert evidence[0]['location']['passage_id'] not in request.messages[1].content
                with immediate_transaction(app.state.local_investigations.path, require_existing=True):
                    pass
                return suggestions(request)

            mock_chat(app, monkeypatch, chat)
            reply = await client.post(uri + '/suggestions/analyze', json=body)
            assert reply.status_code == 200, reply.text
            assert reply.json()['request_id'] == body['request_id'] and reply.json()['version'] == 3
            assert not (await client.get(uri + '/snapshots/' + snapshot['id'])).json()['current']
            assert (await client.post(uri + '/suggestions/analyze', json={**body, 'expected_version': 3}
                                      )).headers['x-error-code'] == 'SUGGESTION_REQUEST_REPLAY'
            page = await history(client, uri, 3)
            batch, = page['analyses']
            finding, action = batch['suggestions']
            assert batch['model'] == MODEL and batch['model_digest'] == 'a' * 64 and batch['provider'] == 'ollama'
            assert batch['id'] == reply.json()['analysis_id'] and batch['input_version'] == 2
            assert batch['evidence'][0]['reference'] == evidence[0]['reference']
            assert batch['evidence'][0]['location'] == evidence[0]['location']
            assert evidence[0]['proof']['citation']['excerpt'] not in str(page)
            assert (await change(client, uri, 3, finding, 'adopt-conclusion', confirmed=True,
                                 description='My finding')).headers['x-error-code'] == 'SUGGESTION_NOT_ACCEPTED'
            assert (await change(client, uri, 3, finding, 'review', review='needs_clarification')).status_code == 422
            assert (await change(client, uri, 3, finding, 'review', review='needs_clarification',
                                 note='Check date.')).status_code == 200
            finding = {**finding, 'version': 2}
            assert (await change(client, uri, 4, finding, 'review', review='accepted',
                                 acknowledge_limitations=True)).status_code == 200
            finding = {**finding, 'version': 3}
            detail = (await client.get(uri + '/suggestions/' + finding['id'], params={'expected_version': 5})).json()
            assert detail['suggestion']['reviewed_version'] == 2
            assert detail['suggestion']['reviewed_by'] == app.state.local_viewer_id
            assert detail['suggestion']['reviewed_at'].endswith('+00:00')

            def interrupted(*args):
                if args[-2] == 'suggestion_adopted_conclusion':
                    raise sqlite3.OperationalError('synthetic adoption event failure')

            authored = '  The registered log mentions the reported condition.  '
            assert (await change(client, uri, 5, finding, 'adopt-conclusion', description=authored,
                                 confirmed=False)).status_code == 422
            assert (await change(client, uri, 5, finding, 'adopt-conclusion', description=finding['text'],
                                 confirmed=True)).headers['x-error-code'] == 'SUGGESTION_WORDING_REQUIRED'
            with monkeypatch.context() as patch:
                patch.setattr(local_investigation_suggestions, 'append_investigation_event', interrupted)
                assert (await change(client, uri, 5, finding, 'adopt-conclusion', description=authored,
                                     confirmed=True)).status_code == 503
            assert (await client.get(uri + '/plan', params={'expected_version': 5})).json()['conclusions'] == []
            assert (await history(client, uri, 5))['analyses'][0]['suggestions'][0]['version'] == 3
            adopted = (await change(client, uri, 5, finding, 'adopt-conclusion', description=authored, confirmed=True)).json()
            result_id = adopted['plan_record']['id']
            assert result_id != finding['id'] and adopted['version'] == 6
            assert (await change(client, uri, 6, finding, 'adopt-conclusion', description=authored,
                                 confirmed=True)).headers['x-error-code'] == 'SUGGESTION_ALREADY_ADOPTED'
            assert (await change(client, uri, 6, action, 'review', review='accepted', acknowledge_limitations=True)).status_code == 200
            action = {**action, 'version': 2}
            action_result = await change(client, uri, 7, action, 'adopt-action', confirmed=True, conclusion_id=result_id,
                                         content={'description': 'Request the dated log.', 'rationale': 'Check chronology.',
                                                  'role': 'Investigator', 'priority': 'Low'})
            assert action_result.status_code == 200, action_result.text
            records = (await client.get(uri + '/plan', params={'expected_version': 8})).json()
            assert records['conclusions'][0]['review'] == 'unreviewed' and records['conclusions'][0]['content']['description'] == authored
            assert records['actions'][0]['status'] == 'Proposed' and records['actions'][0]['review'] == 'unreviewed'
            assert records['actions'][0]['conclusion_id'] == result_id and records['actions'][0]['id'] != action['id']
            events = (await client.get(uri + '/events')).json()['items']
            assert [row['previous_id'] for row in events] == [None] + [row['id'] for row in events[:-1]]
            assert [row['sequence'] for row in events] == list(range(1, len(events) + 1))
            assert [row['kind'] for row in events].count('suggestion_adopted_conclusion') == 1
            assert events[-1]['kind'] == 'suggestion_adopted_action' and events[-1]['investigation_version'] == 8
            assert authored.strip() not in str(events)

    run_offline(exercise())


def test_strict_output_input_bounds_membership_and_supersession(durable_environment, capsys, monkeypatch):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client, api_client(app) as guest:
            await login(client, capsys)
            uri, evidence, body = await prepare(client, historical=True)
            endpoint = uri + '/suggestions/analyze'
            assert (await guest.post(endpoint, json=body)).status_code == 401
            assert (await client.post(endpoint, content=b' ' * (MAX_CONCLUSION_BODY + 1))).status_code == 413
            assert (await client.post(endpoint, content=b'{"model":"x","model":"y"}')).status_code == 422
            assert (await client.post(endpoint, json={**body, 'context': CONTENT})).status_code == 422
            assert (await client.post(endpoint, json={**body, 'model': 'cloud/model'})).status_code == 422
            assert (await client.post(endpoint, json={**body, 'current': body['current'] * 2})).status_code == 422
            for row in ({'id': evidence[1]['id'], 'version': 1}, {**body['current'][0], 'version': 2}):
                assert (await client.post(endpoint, json={**body, 'current': [row]}
                                          )).headers['x-error-code'] == 'SUGGESTION_EVIDENCE_INELIGIBLE'
            foreign = (await client.post(PATH, json=CONTENT)).json()['id']
            assert (await client.post(f'{PATH}/{foreign}/suggestions/analyze',
                                      json={**body, 'expected_version': 1})).status_code == 409
            old_key = None

            async def remember(request):
                nonlocal old_key
                old_key = model_payload(request)['evidence'][0]['key']
                return suggestions(request)

            mock_chat(app, monkeypatch, remember)
            assert (await client.post(endpoint, json=body)).status_code == 200
            old, = (await history(client, uri, 4))['analyses']
            for mode in ('duplicate', 'old', 'unknown', 'prose', 'oversize', 'provider'):
                async def invalid(request):
                    key = model_payload(request)['evidence'][0]['key']
                    if mode == 'duplicate':
                        return ChatResponse('{"version":1,"version":1,"suggestions":[]}', MODEL, 'ollama')
                    if mode == 'old':
                        return response([candidate('finding', [old_key])])
                    if mode == 'unknown':
                        return response([candidate('finding', ['f' * 16 + 'E6'])])
                    if mode == 'prose':
                        return response([candidate('finding', [key], text='unexpected prose')])
                    if mode == 'oversize':
                        return ChatResponse('x' * 2049, MODEL, 'ollama')
                    return ChatResponse('{}', MODEL, 'cloud')

                mock_chat(app, monkeypatch, invalid)
                reply = await client.post(endpoint, json={**body, 'expected_version': 4, 'request_id': uuid4().hex})
                assert reply.status_code == 502, reply.text
            page = await history(client, uri, 4)
            assert all(row['state'] == 'failed' and not row['suggestions'] for row in page['analyses'])
            prior = (await client.get(uri + '/suggestions/' + old['suggestions'][0]['id'],
                                      params={'expected_version': 4})).json()
            assert prior['analysis']['state'] == 'superseded'
            assert (await change(client, uri, 4, old['suggestions'][0], 'review',
                                 review='rejected')).headers['x-error-code'] == 'SUGGESTION_STATE_INVALID'

    run_offline(exercise())


def test_changes_during_inference_and_after_completion_invalidate(durable_environment, capsys, monkeypatch):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client:
            await login(client, capsys)
            uri, evidence, body = await prepare(client)
            endpoint = uri + '/suggestions/analyze'

            async def content_change(request):
                result = await client.put(uri, json={'expected_version': 2, 'content': {**CONTENT, 'notes': 'Changed'}})
                assert result.status_code == 200
                return suggestions(request)

            mock_chat(app, monkeypatch, content_change)
            assert (await client.post(endpoint, json=body)).headers['x-error-code'] == 'INVESTIGATION_VERSION_CONFLICT'
            assert (await history(client, uri, 3))['analyses'][0]['state'] == 'invalidated'

            async def valid(request):
                return suggestions(request)

            mock_chat(app, monkeypatch, valid)
            assert (await client.post(endpoint, json={**body, 'expected_version': 3, 'request_id': uuid4().hex})).status_code == 200
            finding = (await history(client, uri, 4))['analyses'][0]['suggestions'][0]
            assert (await change(client, uri, 4, finding, 'review', review='accepted', acknowledge_limitations=True)).status_code == 200
            corpus = app.state.local_knowledge
            source = evidence[0]['reference']
            corpus.remove(corpus.owner, source['source_id'], source['revision'])
            after = await history(client, uri, 5)
            assert after['version'] == 6 and after['analyses'][0]['state'] == 'invalidated'
            assert after['analyses'][0]['suggestions'][0]['review'] == 'accepted'
            assert (await change(client, uri, 6, {**finding, 'version': 2}, 'adopt-conclusion', description='New',
                                 confirmed=True)).headers['x-error-code'] == 'SUGGESTION_STATE_INVALID'
            assert (await client.post(uri + '/transition', json={'expected_version': 6, 'operation': 'archive'})).status_code == 200
            assert (await client.post(endpoint, json={**body, 'expected_version': 7,
                                                      'request_id': uuid4().hex})).headers['x-error-code'] == 'INVESTIGATION_READ_ONLY'

    run_offline(exercise())


def test_shared_lock_disconnect_and_model_identity_changes(durable_environment, capsys, monkeypatch):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client:
            await login(client, capsys)
            uri, _, body = await prepare(client)
            endpoint = uri + '/suggestions/analyze'
            entered, drained = asyncio.Event(), asyncio.Event()

            async def waiting(_request):
                assert app.state.historical_comparison_lock.locked() and app.state.conclusion_analysis_lock.locked()
                entered.set()
                try:
                    await asyncio.Event().wait()
                finally:
                    drained.set()

            mock_chat(app, monkeypatch, waiting)
            request = client.build_request('POST', endpoint, json=body)
            delivered, sent = False, []

            async def receive():
                nonlocal delivered
                if not delivered:
                    delivered = True
                    return {'type': 'http.request', 'body': request.content, 'more_body': False}
                await asyncio.wait_for(entered.wait(), timeout=5)
                blocked = await client.post(endpoint, json={**body, 'request_id': uuid4().hex})
                assert blocked.headers['x-error-code'] == 'SUGGESTION_BUSY'
                return {'type': 'http.disconnect'}

            async def send(message):
                sent.append(message)

            await app({
                'type': 'http', 'method': 'POST', 'scheme': 'http', 'path': endpoint, 'raw_path': endpoint.encode(),
                'query_string': b'', 'root_path': '', 'http_version': '1.1',
                'headers': [(key.lower(), value) for key, value in request.headers.raw],
                'server': ('127.0.0.1', 8000), 'client': ('127.0.0.1', 123), 'asgi': {'version': '3.0'},
            }, receive, send)
            assert any(message.get('status') == 499 for message in sent) and drained.is_set()
            assert not app.state.historical_comparison_lock.locked() and not app.state.conclusion_analysis_lock.locked()
            assert (await history(client, uri, 2))['analyses'][0]['state'] == 'cancelled'

            async def retag(_target, *, local_only):
                assert local_only
                return health.ModelObservation('available', 'inventory_observed', (MODEL,), ((MODEL, 'b' * 64),))

            async def changed(request):
                monkeypatch.setattr(health, 'observe_ollama', retag)
                return suggestions(request)

            mock_chat(app, monkeypatch, changed)
            reply = await client.post(endpoint, json={**body, 'request_id': uuid4().hex})
            assert reply.headers['x-error-code'] == 'SUGGESTION_MODEL_CHANGED'
            assert (await history(client, uri, 2))['analyses'][0]['suggestions'] == []

            async def timeout(_request):
                raise RuntimeError(MODEL_TIMEOUT_MESSAGE)

            mock_chat(app, monkeypatch, timeout)
            reply = await client.post(endpoint, json={**body, 'request_id': uuid4().hex})
            assert reply.status_code == 504
            assert (await history(client, uri, 2))['analyses'][0]['state'] == 'failed'

            async def valid(request):
                return suggestions(request)

            mock_chat(app, monkeypatch, valid)
            assert (await client.post(endpoint, json={**body, 'request_id': uuid4().hex})).status_code == 200
            finding = (await history(client, uri, 3))['analyses'][0]['suggestions'][0]
            assert (await change(client, uri, 3, finding, 'review', review='accepted',
                                 acknowledge_limitations=True)).status_code == 200

            async def retag_after_review(_target, *, local_only):
                assert local_only
                return health.ModelObservation('available', 'inventory_observed', (MODEL,), ((MODEL, 'c' * 64),))

            monkeypatch.setattr(health, 'observe_ollama', retag_after_review)
            rejected = await change(client, uri, 4, {**finding, 'version': 2}, 'adopt-conclusion',
                                    description='A stale model result is ineligible.', confirmed=True)
            assert rejected.headers['x-error-code'] == 'SUGGESTION_MODEL_CHANGED'
            assert (await history(client, uri, 5))['analyses'][0]['state'] == 'invalidated'
            assert (await client.get(uri + '/plan', params={'expected_version': 5})).json()['conclusions'] == []

    run_offline(exercise())


def test_exact_input_checks_withhold_stale_proof_before_and_after_dispatch(durable_environment, capsys, monkeypatch):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client:
            await login(client, capsys)
            uri, evidence, body = await prepare(client)
            endpoint = uri + '/suggestions/analyze'

            async def forbidden(_request):
                pytest.fail('Ineligible input reached local inference.')

            mock_chat(app, monkeypatch, forbidden)
            long_fields = {field: 'x' * 2000 for field in ('problem', 'symptoms', 'measurements', 'context', 'unknowns')}
            assert (await client.put(uri, json={'expected_version': 2, 'content': {**CONTENT, **long_fields}})).status_code == 200
            result = await client.post(endpoint, json={**body, 'expected_version': 3})
            assert result.headers['x-error-code'] == 'CONCLUSION_LIMIT'
            assert (await client.put(uri, json={'expected_version': 3, 'content': CONTENT})).status_code == 200
            corpus = app.state.local_knowledge
            inspect = type(corpus).inspect_registered_evidence

            def mismatched(self, owner, references):
                return [{**proof, 'citation': {**proof['citation'], 'line': proof['citation']['line'] + 1}}
                        if proof else None for proof in inspect(self, owner, references)]

            with monkeypatch.context() as patch:
                patch.setattr(type(corpus), 'inspect_registered_evidence', mismatched)
                result = await client.post(endpoint, json={**body, 'expected_version': 4})
                assert result.headers['x-error-code'] == 'SUGGESTION_EVIDENCE_CHANGED'
            row, = (await client.get(uri + '/evidence')).json()['items']
            assert row['verification'] == 'unconfirmed' and row['proof'] is None
            assert (await change_evidence(client, uri, row, 5, 'revalidate')).status_code == 200
            row, = (await client.get(uri + '/evidence')).json()['items']
            assert row['verification'] == 'verified' and row['reference'] == evidence[0]['reference']

            async def remove_source(request):
                source = row['reference']
                corpus.remove(corpus.owner, source['source_id'], source['revision'])
                return suggestions(request)

            mock_chat(app, monkeypatch, remove_source)
            result = await client.post(endpoint, json={**body, 'expected_version': 6, 'current': [
                {'id': row['id'], 'version': row['version']}]})
            assert result.headers['x-error-code'] == 'SUGGESTION_EVIDENCE_CHANGED'
            old, = (await history(client, uri, 7))['analyses']
            assert old['state'] == 'invalidated' and old['suggestions'] == []
            stale, = (await client.get(uri + '/evidence')).json()['items']
            assert stale['verification'] == 'stale' and stale['proof'] is None

    run_offline(exercise())
