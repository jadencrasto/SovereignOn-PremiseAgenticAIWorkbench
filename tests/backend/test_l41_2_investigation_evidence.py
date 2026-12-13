"""Offline owner, migration, optimistic evidence and analysis snapshot coverage."""

import asyncio
import json
import sqlite3
from contextlib import closing

import pytest

from backend import local_history
from backend.local_dev import new_viewer
from backend.local_investigation_schema import V3_OBJECTS
from backend.local_investigations import InvestigationContent, InvestigationStore
from backend.rag.local_conclusions import selected_location
from test_a22_async_offline import run_offline
from test_l2_local_turns import api_client, login
from test_l3_durable_history import durable_environment
from test_l32_2_change_impact import mock_chat
from test_l40_2_historical_comparison import candidate, reply, setup
from test_l41_1_investigations import CONTENT, PATH


async def evidence_fixture(client):
    _, authored = await setup(client)
    created = (await client.post(PATH, json=CONTENT)).json()
    return f"{PATH}/{created['id']}", authored


async def attach(client, uri, authored, version, role):
    body = {'expected_version': version, 'role': role,
            'reference': authored[role]['references'][0], 'location': authored[role]['locations'][0]}
    if role == 'historical':
        body['rationale'] = 'Compare reported conditions.'
    return await client.post(uri + '/evidence', json=body)


async def change(client, uri, row, version, operation, **fields):
    return await client.post(f"{uri}/evidence/{row['id']}/change",
                             json={'expected_version': version, 'expected_association_version': row['version'],
                                   'operation': operation, **fields})


def test_role_membership_exact_projection_review_and_removal_events(durable_environment, capsys):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client, api_client(app) as guest:
            await login(client, capsys)
            uri, body = await evidence_fixture(client)
            assert (await guest.get(uri + '/evidence')).status_code == 401
            assert (await client.post(uri + '/evidence', json={
                'expected_version': 1, 'role': 'historical', 'reference': body['historical']['references'][0],
                'location': body['historical']['locations'][0], 'rationale': '   '})).status_code == 422
            for patch in ({'passage_id': 'forged'}, {'document_locator': {'format': 'pdf', 'page': 9}}):
                assert (await client.post(uri + '/evidence', json={
                    'expected_version': 1, 'role': 'current', 'reference': body['current']['references'][0],
                    'location': {**body['current']['locations'][0], **patch}})).status_code == 409
            assert (await attach(client, uri, body, 1, 'current')).json()['version'] == 2
            assert (await attach(client, uri, body, 2, 'current')).status_code == 409
            assert (await attach(client, uri, body, 2, 'historical')).json()['version'] == 3
            current, history = (await client.get(uri + '/evidence')).json()['items']
            assert current['role'] == 'current' and current['rationale'] is None and current['proof']
            assert history['role'] == 'historical' and history['location'] == selected_location(history['proof']['citation'])
            assert (await change(client, uri, history, 3, 'review', review='reviewed')).status_code == 422
            assert (await change(client, uri, history, 3, 'review', review='reviewed', acknowledge_limitations=True)).json()['version'] == 4
            history = (await client.get(uri + '/evidence')).json()['items'][1]
            assert history['reviewed_by'] == app.state.local_viewer_id and history['reviewed_at'].endswith('+00:00')
            assert (await change(client, uri, history, 4, 'rationale', rationale='Revised rationale')).json()['version'] == 5
            history = (await client.get(uri + '/evidence')).json()['items'][1]
            assert history['review'] == 'unreviewed'
            assert (await change(client, uri, history, 5, 'remove')).json()['version'] == 6
            assert [row['id'] for row in (await client.get(uri + '/evidence')).json()['items']] == [current['id']]
            events = (await client.get(uri + '/events')).json()['items']
            assert [event['sequence'] for event in events] == list(range(1, 7))
            assert [event['previous_id'] for event in events] == [None] + [event['id'] for event in events[:-1]]
            assert events[-1]['kind'] == 'historical_evidence_removed' and events[-1]['actor'] == app.state.local_viewer_id
            assert (await client.delete(uri + '/events/' + events[0]['id'])).status_code in (404, 405)

    run_offline(exercise())


def test_source_loss_withholds_excerpts_and_invalidates_report_snapshot(durable_environment, capsys):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client:
            await login(client, capsys)
            uri, body = await evidence_fixture(client)
            await attach(client, uri, body, 1, 'current')
            await attach(client, uri, body, 2, 'historical')
            report = (await client.post(uri + '/report-snapshots', json={'expected_version': 3})).json()
            assert report['version'] == 3 and {row['role'] for row in report['evidence']} == {'current', 'historical'}
            assert all('proof' not in row for row in report['evidence'])
            old = body['historical']['references'][0]
            corpus = app.state.local_knowledge
            corpus.remove(corpus.owner, old['source_id'], old['revision'])
            page = (await client.get(uri + '/evidence?expected_version=3')).json()
            assert page['version'] == 4
            current, history = page['items']
            assert current['proof'] is not None and history['verification'] == 'stale' and history['proof'] is None
            assert history['reference'] == old and history['rationale'] == 'Compare reported conditions.'
            saved = (await client.get(uri + '/snapshots/' + report['id'])).json()
            assert saved['current'] is False and saved['manifest']['evidence'][1]['reference'] == old
            assert (await change(client, uri, history, 4, 'revalidate')).json()['version'] == 5
            assert (await client.get(uri + '/evidence')).json()['items'][1]['verification'] == 'stale'

    run_offline(exercise())


def test_bound_analysis_persists_result_and_rejects_wrong_roles_foreign_ids_and_replays(durable_environment, capsys, monkeypatch):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client:
            await login(client, capsys)
            uri, body = await evidence_fixture(client)
            await attach(client, uri, body, 1, 'current')
            await attach(client, uri, body, 2, 'historical')
            current, history = (await client.get(uri + '/evidence')).json()['items']
            picks = {'current': [{'id': current['id'], 'version': 1}], 'historical': [{'id': history['id'], 'version': 1}]}
            query = {'request_id': '1' * 32, 'model': body['model'], 'expected_version': 3, **picks}
            endpoint = uri + '/historical-analysis'
            calls = []

            async def chat(request):
                calls.append(request)
                assert not request.images and not request.stream and 'untrusted data' in request.messages[0].content
                return reply([candidate(request)])

            mock_chat(app, monkeypatch, chat)
            assert (await client.post(endpoint, json={**query, 'expected_version': 2})).status_code == 409
            assert (await client.post(endpoint, json={**query, 'current': picks['historical'], 'historical': picks['current']})).status_code == 409
            other = (await client.post(PATH, json=CONTENT)).json()
            assert (await client.post(f"{PATH}/{other['id']}/historical-analysis", json={**query, 'expected_version': 1})).status_code == 409
            assert not calls
            response = await client.post(endpoint, json=query)
            assert response.status_code == 200
            result = response.json()
            saved = (await client.get(uri + '/snapshots/' + result['snapshot_id'])).json()
            assert saved['current'] and saved['manifest']['current'] == picks['current']
            assert saved['result']['suggestions'][0]['historical'] == [history['id']]
            assert 'excerpt' not in json.dumps(saved)
            assert (await client.post(endpoint, json=query)).headers['x-error-code'] == 'ANALYSIS_REQUEST_REPLAY'
            assert len(calls) == 1
            assert (await change(client, uri, history, 3, 'rationale', rationale='New conditions.')).status_code == 200
            assert not (await client.get(uri + '/snapshots/' + result['snapshot_id'])).json()['current']

    run_offline(exercise())


def test_mutation_during_inference_rejects_result_without_held_transaction(durable_environment, capsys, monkeypatch):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client:
            await login(client, capsys)
            uri, body = await evidence_fixture(client)
            await attach(client, uri, body, 1, 'current')
            await attach(client, uri, body, 2, 'historical')
            current, history = (await client.get(uri + '/evidence')).json()['items']
            entered, finish = asyncio.Event(), asyncio.Event()

            async def chat(request):
                entered.set()
                await finish.wait()
                return reply([candidate(request)])

            mock_chat(app, monkeypatch, chat)
            pending = asyncio.create_task(client.post(uri + '/historical-analysis', json={
                'request_id': '2' * 32, 'model': body['model'], 'expected_version': 3,
                'current': [{'id': current['id'], 'version': 1}], 'historical': [{'id': history['id'], 'version': 1}],
            }))
            try:
                await asyncio.wait_for(entered.wait(), timeout=5)
                assert (await change(client, uri, history, 3, 'remove')).status_code == 200
            finally:
                finish.set()
            response = await pending
            assert response.status_code == 409 and 'suggestions' not in response.json()
            events = (await client.get(uri + '/events')).json()['items']
            assert [event['kind'] for event in events[-3:]] == ['analysis_snapshot_created', 'historical_evidence_removed', 'analysis_failed']

    run_offline(exercise())


def test_v2_preserves_records_on_interrupted_migration_and_retry(durable_environment, monkeypatch):
    root, _ = durable_environment
    viewer, _ = new_viewer()

    class Retention:
        def ensure_root(self):
            root.mkdir(mode=0o700, exist_ok=True)

    retention = Retention()
    retention.root = root
    history = local_history.LocalHistoryStore(retention, viewer)
    record = InvestigationStore(history.path).create(viewer.id, InvestigationContent.model_validate(CONTENT))
    with closing(sqlite3.connect(history.path)) as conn, conn:
        for table in ('investigation_final_reports', 'investigation_suggestions', 'investigation_suggestion_analyses',
                      'investigation_conclusion_evidence', 'investigation_actions', 'investigation_conclusions',
                      'investigation_snapshots', 'investigation_events', 'investigation_evidence'):
            conn.execute(f'DROP TABLE {table}')
        conn.execute('DROP INDEX idx_investigation_identity_owner')
        conn.execute('PRAGMA user_version=2')
    initialize = local_history.initialize_evidence

    def fail(conn):
        initialize(conn)
        raise RuntimeError('interrupted v3 migration')

    monkeypatch.setattr(local_history, 'initialize_evidence', fail)
    with pytest.raises(RuntimeError, match='interrupted v3 migration'):
        local_history.LocalHistoryStore(retention, viewer)
    with closing(sqlite3.connect(history.path)) as conn:
        assert conn.execute('PRAGMA user_version').fetchone() == (2,)
        assert not set(conn.execute('SELECT type,name FROM sqlite_schema')) & V3_OBJECTS
    monkeypatch.setattr(local_history, 'initialize_evidence', initialize)
    local_history.LocalHistoryStore(retention, viewer)
    local_history.LocalHistoryStore(retention, viewer)
    assert InvestigationStore(history.path).get(viewer.id, record.id) == record
    with closing(sqlite3.connect(history.path)) as conn:
        assert conn.execute('PRAGMA user_version').fetchone() == (6,)
        assert conn.execute('PRAGMA foreign_key_check').fetchone() is None

def test_evidence_event_failure_rolls_back_membership_and_investigation_version(durable_environment, capsys, monkeypatch):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client:
            await login(client, capsys)
            uri, body = await evidence_fixture(client)
            from backend import local_investigation_evidence

            def fail(*_args):
                raise sqlite3.OperationalError('synthetic event failure')

            with monkeypatch.context() as patch:
                patch.setattr(local_investigation_evidence, 'append_investigation_event', fail)
                assert (await attach(client, uri, body, 1, 'current')).status_code == 503
            assert (await client.get(uri + '/evidence')).json() == {'version': 1, 'items': []}
            assert [event['kind'] for event in (await client.get(uri + '/events')).json()['items']] == ['investigation_created']
            assert (await attach(client, uri, body, 1, 'current')).status_code == 201

    run_offline(exercise())


def test_cancel_drains_inference_and_leaves_no_completed_event(durable_environment, capsys, monkeypatch):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client:
            await login(client, capsys)
            uri, body = await evidence_fixture(client)
            await attach(client, uri, body, 1, 'current')
            await attach(client, uri, body, 2, 'historical')
            current, history = (await client.get(uri + '/evidence')).json()['items']
            query = {'request_id': '3' * 32, 'model': body['model'], 'expected_version': 3,
                     'current': [{'id': current['id'], 'version': 1}], 'historical': [{'id': history['id'], 'version': 1}]}
            entered, drained = asyncio.Event(), asyncio.Event()

            async def wait(_request):
                entered.set()
                try:
                    await asyncio.Event().wait()
                finally:
                    drained.set()

            mock_chat(app, monkeypatch, wait)
            pending = asyncio.create_task(client.post(uri + '/historical-analysis', json=query))
            await asyncio.wait_for(entered.wait(), timeout=5)
            busy = await client.post(uri + '/historical-analysis', json={**query, 'request_id': '4' * 32})
            assert busy.status_code == 409 and busy.headers['x-error-code'] == 'HISTORICAL_BUSY'
            pending.cancel()
            with pytest.raises(asyncio.CancelledError):
                await pending
            assert drained.is_set() and not app.state.historical_comparison_lock.locked()
            events = (await client.get(uri + '/events')).json()['items']
            assert all(item['kind'] != 'analysis_completed' for item in events)

    run_offline(exercise())

def test_membership_change_during_readiness_prevents_provider_dispatch(durable_environment, capsys, monkeypatch):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client:
            await login(client, capsys)
            uri, body = await evidence_fixture(client)
            await attach(client, uri, body, 1, 'current')
            await attach(client, uri, body, 2, 'historical')
            current, history = (await client.get(uri + '/evidence')).json()['items']
            from backend.health import routes as health
            entered, resume = asyncio.Event(), asyncio.Event()

            async def refresh(_state):
                entered.set()
                await resume.wait()

            async def forbidden(_request):
                pytest.fail('Obsolete association membership reached the model')

            monkeypatch.setattr(health, 'refresh_local_inventory', refresh)
            mock_chat(app, monkeypatch, forbidden)
            pending = asyncio.create_task(client.post(uri + '/historical-analysis', json={
                'request_id': '5' * 32, 'model': body['model'], 'expected_version': 3,
                'current': [{'id': current['id'], 'version': 1}], 'historical': [{'id': history['id'], 'version': 1}],
            }))
            try:
                await asyncio.wait_for(entered.wait(), timeout=5)
                assert (await change(client, uri, history, 3, 'remove')).status_code == 200
            finally:
                resume.set()
            response = await pending
            assert response.status_code == 409 and 'suggestions' not in response.json()

    run_offline(exercise())
