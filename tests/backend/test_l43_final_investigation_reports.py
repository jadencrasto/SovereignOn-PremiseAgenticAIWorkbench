"""Socket-free tests of saved final reports, migrations, and review integrity."""

import asyncio
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import uuid4

import pytest

from backend import local_history, local_investigation_reports
from backend.auth.models import User
from backend.auth.security import hash_password
from backend.local_dev import new_viewer
from backend.local_investigation_plan import ActionMutation, InvestigationPlanStore
from backend.local_investigation_reports import Checklist
from backend.local_investigation_schema import V6_OBJECTS
from backend.local_investigations import InvestigationContent
from test_a22_async_offline import run_offline
from test_l2_local_turns import api_client, login
from test_l3_durable_history import durable_environment
from test_l32_2_change_impact import mock_chat
from test_l41_1_investigations import CONTENT, PATH
from test_l42_1_investigation_plan import command, owned_uri
from test_l42_2_saved_suggestions import change, history, prepare, suggestions


def all_checks():
    return dict.fromkeys(Checklist.model_fields, True)


async def generate(client, uri, version, **fields):
    return await client.post(uri + '/reports', json={'expected_version': version, **fields})


async def get_report(client, uri, version, report_id=None):
    path = '/reports' + ('/' + report_id if report_id else '')
    reply = await client.get(uri + path, params={'expected_version': version})
    assert reply.status_code == 200, reply.text
    return reply.json()


async def review(client, uri, version, report, decision='acknowledged', **fields):
    return await client.post(f"{uri}/reports/{report['id']}/review", json={
        'expected_version': version, 'expected_report_version': report['version'],
        'decision': decision, 'checklist': all_checks(), **fields,
    })


def test_v5_to_v6_migration_rolls_back_retries_and_preserves_existing_inputs(durable_environment, monkeypatch):
    root, _ = durable_environment
    viewer, _ = new_viewer()
    retention = SimpleNamespace(root=root, ensure_root=lambda: root.mkdir(exist_ok=True))
    database = local_history.LocalHistoryStore(retention, viewer).path
    store = InvestigationPlanStore(database)
    record = store.create(viewer.id, InvestigationContent.model_validate(CONTENT))
    action = store.mutate(viewer.id, record.id, ActionMutation.model_validate({
        'operation': 'create', 'expected_version': 1,
        'content': {'description': 'Retrieve an inspection register.', 'role': 'Investigator', 'rationale': 'Review scope.'},
    }), [])
    snapshot = store.snapshot(viewer.id, record.id, 2, 'report', {'content': CONTENT, 'evidence': []})
    with closing(sqlite3.connect(database)) as conn, conn:
        conn.execute('DROP TABLE investigation_final_reports')
        conn.execute('DROP INDEX idx_investigation_snapshots_owner_id')
        conn.execute('PRAGMA user_version=5')
        events = conn.execute('SELECT * FROM investigation_events').fetchall()
    original = local_history.initialize_final_reports

    def interrupt(conn):
        original(conn)
        raise RuntimeError('synthetic v6 migration interruption')

    monkeypatch.setattr(local_history, 'initialize_final_reports', interrupt)
    with pytest.raises(RuntimeError, match='synthetic v6'):
        local_history.LocalHistoryStore(retention, viewer)
    with closing(sqlite3.connect(database)) as conn:
        assert conn.execute('PRAGMA user_version').fetchone() == (5,)
        assert not set(conn.execute('SELECT type,name FROM sqlite_schema')) & V6_OBJECTS
    monkeypatch.setattr(local_history, 'initialize_final_reports', original)
    local_history.LocalHistoryStore(retention, viewer)
    local_history.LocalHistoryStore(retention, viewer)
    assert store.plan(viewer.id, record.id, 2, [])['actions'][0]['id'] == action['id']
    assert store.get_snapshot(viewer.id, record.id, snapshot)['current']
    with closing(sqlite3.connect(database)) as conn, conn:
        assert conn.execute('PRAGMA user_version').fetchone() == (6,)
        assert conn.execute('PRAGMA foreign_key_check').fetchall() == []
        assert conn.execute('SELECT * FROM investigation_events').fetchall() == events
        assert conn.execute('SELECT count(*) FROM investigation_final_reports').fetchone() == (0,)
        conn.execute('DROP INDEX idx_investigation_final_reports_snapshot')
        conn.execute('CREATE INDEX idx_investigation_final_reports_snapshot ON investigation_final_reports(state)')
    with pytest.raises(RuntimeError, match='unexpected final investigation report layout'):
        local_history.LocalHistoryStore(retention, viewer)


def test_report_binds_exact_saved_plan_evidence_and_adoption(durable_environment, capsys, monkeypatch):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client:
            await login(client, capsys)
            uri, evidence, body = await prepare(client, historical=True)

            async def chat(request):
                return suggestions(request)

            mock_chat(app, monkeypatch, chat)
            assert (await client.post(uri + '/suggestions/analyze', json=body)).status_code == 200
            batch, = (await history(client, uri, 4))['analyses']
            finding, unadopted = batch['suggestions']
            assert (await change(client, uri, 4, finding, 'review', review='accepted',
                                 acknowledge_limitations=True)).status_code == 200
            adopted = (await change(client, uri, 5, {**finding, 'version': 2}, 'adopt-conclusion',
                                    description='  The saved log contains the reported observation.  ', confirmed=True)).json()
            conclusion_id = adopted['plan_record']['id']
            action = (await command(client, uri, 'actions', 6, 'create', conclusion_id=conclusion_id,
                                    content={'description': 'Check date', 'role': 'Investigator', 'priority': 'High',
                                             'notes': 'Compare the recorded dates.', 'due': '2026-12-31'})).json()
            closed = await command(client, uri, 'actions', 7, 'status', action, status='Completed')
            assert closed.status_code == 200

            async def forbidden(_request):
                pytest.fail('Final report assembly must be model-free.')

            mock_chat(app, monkeypatch, forbidden)
            for fields in ({'content': CONTENT}, {'timeline': []}, {'owner_id': 'spoof'}, {'template_values': {}}):
                assert (await generate(client, uri, 8, **fields)).status_code == 422
            reply = await generate(client, uri, 8)
            assert reply.status_code == 200, reply.text
            item = reply.json()
            assert item['revision'] == item['version'] == 1 and item['state'] == 'generated'
            assert item['investigation_version'] == 8 and item['current_investigation_version'] == 8 and item['current']
            assert item['input']['content']['measurements'] == CONTENT['measurements']
            assert item['input']['content']['template'] == CONTENT['template']
            by_role = {row['role']: row for row in item['input']['evidence']}
            for original in evidence:
                row = by_role[original['role']]
                assert {key: row[key] for key in ('id', 'version', 'reference', 'location')} == {
                    key: original[key] for key in ('id', 'version', 'reference', 'location')}
                assert row['verification'] == 'verified' and 'proof' not in row
                assert original['proof']['citation']['excerpt'] not in reply.text
            conclusion, = item['content']['conclusions']
            captured_action, = item['content']['actions']
            assert conclusion['id'] == conclusion_id and conclusion['review'] == 'unreviewed'
            assert conclusion['content']['description'] == '  The saved log contains the reported observation.  '
            assert captured_action['id'] == action['id'] and captured_action['version'] == 2
            assert captured_action['status'] == 'Completed' and captured_action['relationship'] == 'linked'
            provenance, = item['content']['adoption']
            assert provenance['id'] == finding['id'] and provenance['analysis_id'] == batch['id']
            assert provenance['provider'] == 'ollama' and provenance['conclusion_id'] == conclusion_id
            assert unadopted['id'] not in reply.text and unadopted['text'] not in reply.text
            assert any('Timeline events' in line for line in item['content']['limitations'])
            snapshot = (await client.get(uri + '/snapshots/' + item['snapshot_id'])).json()
            assert snapshot['manifest'] == item['input'] and snapshot['version'] == 8
            assert (await generate(client, uri, 8)).json() == item
            assert (await get_report(client, uri, 8, item['id'])) == item
            assert (await get_report(client, uri, 8))['current_id'] == item['id']

    run_offline(exercise())


def test_rejection_regeneration_acknowledgement_and_versioned_history(durable_environment, capsys):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client:
            await login(client, capsys)
            uri = owned_uri((await client.post(PATH, json=CONTENT)).json())
            first = (await generate(client, uri, 1)).json()
            assert (await review(client, uri, 1, first, checklist={'investigation': True})).status_code == 422
            assert (await review(client, uri, 1, first, decision='rejected', note='  ')).status_code == 422
            rejection = await review(client, uri, 1, first, decision='rejected', note='Clarify the recorded scope.',
                                     checklist={'investigation': True})
            assert rejection.status_code == 200
            rejected = rejection.json()
            assert rejected['state'] == 'rejected' and rejected['version'] == 2 and rejected['checklist']['investigation']
            assert (await review(client, uri, 1, rejected)).headers['x-error-code'] == 'REPORT_ALREADY_REVIEWED'
            second = (await generate(client, uri, 1)).json()
            assert second['revision'] == 2 and second['id'] != first['id'] and second['snapshot_id'] != first['snapshot_id']
            assert second['checklist'] is None and second['state'] == 'generated'
            replaced = await get_report(client, uri, 1, first['id'])
            assert replaced['currentness'] == 'superseded' and replaced['review_note'] == 'Clarify the recorded scope.'
            assert (await review(client, uri, 1, replaced)).headers['x-error-code'] == 'REPORT_NOT_CURRENT'
            attempts = await asyncio.gather(*(review(client, uri, 1, second) for _ in range(2)))
            assert sorted(item.status_code for item in attempts) == [200, 409]
            acknowledged = next(item.json() for item in attempts if item.status_code == 200)
            assert acknowledged['state'] == 'acknowledged' and acknowledged['reviewed_version'] == 1
            assert acknowledged['reviewed_by'] == app.state.local_viewer_id and acknowledged['reviewed_at'].endswith('+00:00')
            assert acknowledged['checklist'] == all_checks()
            assert (await generate(client, uri, 1)).json()['id'] == second['id']
            paged = (await client.get(uri + '/reports', params={'expected_version': 1, 'limit': 1})).json()
            assert paged['next_before'] == 2 and len(paged['items']) == 1 and paged['current_id'] == second['id']
            older = (await client.get(uri + '/reports', params={'expected_version': 1, 'before': 2})).json()
            assert [item['id'] for item in older['items']] == [first['id']]
            changed = await client.put(uri, json={'expected_version': 1, 'content': {**CONTENT, 'notes': 'New scope'}})
            assert changed.status_code == 200
            page = await get_report(client, uri, 2)
            assert page['current_id'] is None and all(item['currentness'] == 'stale' for item in page['items'])
            assert (await review(client, uri, 2, acknowledged)).headers['x-error-code'] == 'REPORT_NOT_CURRENT'
            third = (await generate(client, uri, 2)).json()
            assert third['revision'] == 3 and third['input']['content']['notes'] == 'New scope'
            for version, operation in ((2, 'activate'), (3, 'complete')):
                assert (await client.post(uri + '/transition', json={'expected_version': version,
                                                                    'operation': operation})).status_code == 200
            completed = (await generate(client, uri, 4)).json()
            assert completed['input']['lifecycle'] == 'completed' and completed['revision'] == 4
            assert (await client.post(uri + '/transition', json={'expected_version': 4, 'operation': 'archive'})).status_code == 200
            assert (await generate(client, uri, 5)).headers['x-error-code'] == 'REPORT_ARCHIVED'
            assert (await review(client, uri, 5, completed)).headers['x-error-code'] == 'REPORT_ARCHIVED'
            archived = await get_report(client, uri, 5, second['id'])
            assert archived['state'] == 'acknowledged' and archived['currentness'] == 'stale'

    run_offline(exercise())


def test_exact_evidence_withdrawal_retires_report_and_retains_metadata(durable_environment, capsys, monkeypatch):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client:
            await login(client, capsys)
            uri, evidence, _ = await prepare(client, historical=True)
            first = (await generate(client, uri, 3)).json()
            corpus = app.state.local_knowledge
            source = evidence[1]['reference']
            corpus.remove(corpus.owner, source['source_id'], source['revision'])
            stale_decision = await review(client, uri, 3, first)
            assert stale_decision.status_code == 409
            old = await get_report(client, uri, 4, first['id'])
            assert old['state'] == 'generated' and old['currentness'] == 'stale'
            inspect = type(corpus).inspect_registered_evidence

            def mismatch(self, owner, references):
                return [{**proof, 'citation': {**proof['citation'], 'line': proof['citation']['line'] + 1}}
                        if proof else None for proof in inspect(self, owner, references)]

            with monkeypatch.context() as patch:
                patch.setattr(type(corpus), 'inspect_registered_evidence', mismatch)
                assert (await generate(client, uri, 4)).status_code == 409
            second = (await generate(client, uri, 5)).json()
            register = {row['role']: row for row in second['input']['evidence']}
            assert register['historical']['verification'] == 'stale' and register['historical']['reference'] == source
            assert register['current']['verification'] == 'unconfirmed'
            assert all('proof' not in row for row in register.values())
            assert (await review(client, uri, 5, second)).status_code == 200
            assert (await get_report(client, uri, 5, first['id']))['input'] == first['input']

    run_offline(exercise())


def test_owner_isolation_and_atomic_mutations(durable_environment, capsys, monkeypatch):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client, api_client(app) as other:
            await login(client, capsys)
            uri = owned_uri((await client.post(PATH, json=CONTENT)).json())
            assert (await other.get(uri + '/reports', params={'expected_version': 1})).status_code == 401
            app.state.auth_store.create_user(User(
                id=str(uuid4()), username='other-report-viewer', password_hash=hash_password('TestPass123$'),
                role='viewer', clearance='L1', created_at=datetime.now(timezone.utc).isoformat()))
            assert (await other.post('/api/auth/login', json={'username': 'other-report-viewer',
                                                             'password': 'TestPass123$'})).status_code == 200
            assert (await generate(other, uri, 1)).status_code == 403
            assert (await other.get(uri + '/reports', params={'expected_version': 1})).status_code == 403

            def interrupt(*_args):
                raise sqlite3.OperationalError('synthetic event failure')

            with monkeypatch.context() as patch:
                patch.setattr(local_investigation_reports, 'append_investigation_event', interrupt)
                assert (await generate(client, uri, 1)).status_code == 503
            assert (await get_report(client, uri, 1))['items'] == []
            database = app.state.local_investigations.path
            with closing(sqlite3.connect(database)) as conn:
                assert conn.execute('SELECT count(*) FROM investigation_snapshots').fetchone() == (0,)
            assert (await client.get(uri + '/events')).json()['items'][0]['kind'] == 'investigation_created'
            results = await asyncio.gather(generate(client, uri, 1), generate(client, uri, 1))
            assert all(result.status_code == 200 for result in results)
            first, second = [result.json() for result in results]
            assert first['id'] == second['id']
            assert (await review(other, uri, 1, first)).status_code == 403
            foreign = owned_uri((await client.post(PATH, json=CONTENT)).json())
            assert (await client.get(foreign + '/reports/' + first['id'], params={'expected_version': 1})).status_code == 404
            with monkeypatch.context() as patch:
                patch.setattr(local_investigation_reports, 'append_investigation_event', interrupt)
                assert (await review(client, uri, 1, first)).status_code == 503
            assert (await get_report(client, uri, 1, first['id']))['state'] == 'generated'
            assert (await review(client, uri, 1, first)).status_code == 200
            events = (await client.get(uri + '/events')).json()['items']
            assert [item['kind'] for item in events] == ['investigation_created', 'report_snapshot_created',
                                                         'final_report_generated', 'final_report_acknowledged']
            assert [item['previous_id'] for item in events] == [None] + [item['id'] for item in events[:-1]]

    run_offline(exercise())
