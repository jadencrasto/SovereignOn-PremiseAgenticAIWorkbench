"""Offline durable plan migration, review, concurrency, and evidence regressions."""

import asyncio
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import uuid4

import pytest

from backend import local_history, local_investigation_plan
from backend.auth.models import User
from backend.auth.security import hash_password
from backend.local_dev import new_viewer
from backend.local_investigation_schema import V4_OBJECTS
from backend.local_investigations import InvestigationContent, InvestigationStore
from test_a22_async_offline import run_offline
from test_l2_local_turns import api_client, login
from test_l3_durable_history import durable_environment
from test_l41_1_investigations import CONTENT, PATH
from test_l41_2_investigation_evidence import attach, change, evidence_fixture


async def command(client, uri, group, expected, operation, target=None, **fields):
    if target:
        fields.update(id=target['id'], expected_record_version=target['record_version'])
    return await client.post(uri + '/' + group,
                             json={'operation': operation, 'expected_version': expected, **fields})


async def plan(client, uri, expected):
    response = await client.get(uri + '/plan', params={'expected_version': expected})
    assert response.status_code == 200, response.text
    assert response.json()['investigation_id'] == uri.rsplit('/', 1)[-1]
    return response.json()


def conclusion(category='Confirmed observations', **fields):
    return {'category': category, 'description': '  Observed at first inspection.  ', **fields}


def selection(row):
    return {key: row[key] for key in ('id', 'version')}


def owned_uri(record):
    return f"{PATH}/{record['id']}"


def test_v3_migration_preserves_existing_rows_and_rolls_back(durable_environment, monkeypatch):
    root, _ = durable_environment
    viewer, _ = new_viewer()
    retention = SimpleNamespace(root=root, ensure_root=lambda: root.mkdir(exist_ok=True))
    history = local_history.LocalHistoryStore(retention, viewer)
    record = InvestigationStore(history.path).create(viewer.id, InvestigationContent.model_validate(CONTENT))
    with closing(sqlite3.connect(history.path)) as conn, conn:
        for table in ('investigation_final_reports', 'investigation_suggestions', 'investigation_suggestion_analyses',
                      'investigation_conclusion_evidence', 'investigation_actions', 'investigation_conclusions'):
            conn.execute(f'DROP TABLE {table}')
        conn.execute('DROP INDEX idx_investigation_snapshots_owner_id')
        conn.execute('DROP INDEX idx_investigation_evidence_owner_id')
        conn.execute('PRAGMA user_version=3')
        old_events = conn.execute('SELECT * FROM investigation_events').fetchall()
    initialize = local_history.initialize_plan

    def interrupt(conn):
        initialize(conn)
        raise RuntimeError('synthetic interrupted plan migration')

    monkeypatch.setattr(local_history, 'initialize_plan', interrupt)
    with pytest.raises(RuntimeError, match='interrupted plan migration'):
        local_history.LocalHistoryStore(retention, viewer)
    with closing(sqlite3.connect(history.path)) as conn:
        assert conn.execute('PRAGMA user_version').fetchone() == (3,)
        assert not set(conn.execute('SELECT type,name FROM sqlite_schema')) & V4_OBJECTS
        assert conn.execute('SELECT * FROM investigation_events').fetchall() == old_events
    monkeypatch.setattr(local_history, 'initialize_plan', initialize)
    local_history.LocalHistoryStore(retention, viewer)
    local_history.LocalHistoryStore(retention, viewer)
    assert InvestigationStore(history.path).get(viewer.id, record.id) == record
    with closing(sqlite3.connect(history.path)) as conn, conn:
        assert conn.execute('PRAGMA user_version').fetchone() == (6,)
        assert conn.execute('PRAGMA foreign_key_check').fetchall() == []
        assert conn.execute('SELECT * FROM investigation_events').fetchall() == old_events
        assert all(conn.execute(f'SELECT count(*) FROM {table}').fetchone() == (0,)
                   for table in ('investigation_conclusions', 'investigation_actions', 'investigation_conclusion_evidence'))
        conn.execute('DROP INDEX idx_investigation_conclusion_evidence_association')
        conn.execute('CREATE INDEX idx_investigation_conclusion_evidence_association ON investigation_conclusion_evidence(role)')
    with pytest.raises(RuntimeError, match='unexpected investigation plan layout'):
        local_history.LocalHistoryStore(retention, viewer)


def test_exact_role_scope_and_evidence_invalidation(durable_environment, capsys, monkeypatch):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client:
            await login(client, capsys)
            uri, authored = await evidence_fixture(client)
            await attach(client, uri, authored, 1, 'current')
            await attach(client, uri, authored, 2, 'historical')
            current, historical = (await client.get(uri + '/evidence')).json()['items']
            fields = conclusion('Supported findings', context='Association does not establish cause.')
            for links in ([], [selection(historical)]):
                reply = await command(client, uri, 'conclusions', 3, 'create', content=fields, evidence=links)
                assert reply.headers['x-error-code'] == 'PLAN_CURRENT_EVIDENCE_REQUIRED'
            for links, expected in (([selection(current)] * 2, 422),
                                    ([{**selection(current), 'role': 'historical'}], 422),
                                    ([{**selection(current), 'version': 2}], 409)):
                assert (await command(client, uri, 'conclusions', 3, 'create',
                                      content=fields, evidence=links)).status_code == expected
            other = owned_uri((await client.post(PATH, json=CONTENT)).json())
            reply = await command(client, other, 'conclusions', 1, 'create', content=fields, evidence=[selection(current)])
            assert reply.headers['x-error-code'] == 'PLAN_EVIDENCE_INELIGIBLE'
            made = (await command(client, uri, 'conclusions', 3, 'create', content=fields,
                                  evidence=[selection(current), selection(historical)])).json()
            row, = (await plan(client, uri, 4))['conclusions']
            by_role = {link['role']: link for link in row['evidence']}
            assert by_role['current']['reference'] == current['reference']
            assert by_role['historical']['location'] == historical['location']
            assert 'excerpt' not in by_role['current'] and 'proof' not in by_role['current']
            assert row['content']['description'] == fields['description']
            assert row['review'] == 'unreviewed'
            accepted = (await command(client, uri, 'conclusions', 4, 'review', made,
                                      review='accepted', acknowledge_limitations=True)).json()
            row, = (await plan(client, uri, 5))['conclusions']
            assert row['review'] == 'accepted' and row['reviewed_by'] == app.state.local_viewer_id
            assert row['reviewed_at'].endswith('+00:00') and row['reviewed_record_version'] == 1
            report = (await client.post(uri + '/report-snapshots', json={'expected_version': 5})).json()
            corpus = app.state.local_knowledge
            inspect = type(corpus).inspect_registered_evidence

            def wrong_locator(self, owner, references):
                proofs = inspect(self, owner, references)
                return [{**proof, 'citation': {**proof['citation'], 'passage_id': 'wrong'}}
                        if proof and proof['reference'] == historical['reference'] else proof for proof in proofs]

            with monkeypatch.context() as patch:
                patch.setattr(type(corpus), 'inspect_registered_evidence', wrong_locator)
                result = await plan(client, uri, 5)
                assert result['version'] == 6
            row, = result['conclusions']
            assert row['review'] == 'unreviewed' and row['version'] == accepted['record_version'] + 1
            assert {item['role']: item['verification'] for item in row['evidence']} == {
                'current': 'verified', 'historical': 'unconfirmed',
            }
            assert not (await client.get(uri + '/snapshots/' + report['id'])).json()['current']
            assert 'conclusions' not in report
            historical = next(item for item in (await client.get(uri + '/evidence')).json()['items'] if item['role'] == 'historical')
            assert historical['proof'] is None
            assert (await change(client, uri, historical, 6, 'revalidate')).json()['version'] == 7
            row, = (await plan(client, uri, 7))['conclusions']
            assert row['review'] == 'unreviewed'
            target = {'id': row['id'], 'record_version': row['version']}
            assert (await command(client, uri, 'conclusions', 7, 'review', target, review='accepted',
                                  acknowledge_limitations=True)).headers['x-error-code'] == 'PLAN_REVIEW_INELIGIBLE'
            exact = (await client.get(uri + '/evidence')).json()['items']
            edited = (await command(client, uri, 'conclusions', 7, 'edit', target, content=fields,
                                    evidence=[selection(item) for item in exact])).json()
            assert (await command(client, uri, 'conclusions', 8, 'review', edited,
                                  review='accepted', acknowledge_limitations=True)).status_code == 200
            corpus.remove(corpus.owner, current['reference']['source_id'], current['reference']['revision'])
            stale = await plan(client, uri, 9)
            assert stale['version'] == 10 and stale['conclusions'][0]['review'] == 'unreviewed'
            assert any(item['verification'] == 'stale' and item['reference'] == current['reference']
                       for item in stale['conclusions'][0]['evidence'])
            events = (await client.get(uri + '/events')).json()['items']
            assert sum(item['kind'] == 'conclusion_evidence_invalidated' for item in events) == 2
            assert not any('excerpt' in item['payload'] or 'description' in item['payload'] for item in events
                           if item['kind'].startswith('conclusion_'))

    run_offline(exercise())


def test_actions_and_conclusions_have_independent_versions_and_reviews(durable_environment, capsys):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client:
            await login(client, capsys)
            uri = owned_uri((await client.post(PATH, json=CONTENT)).json())
            previous = (await command(client, uri, 'conclusions', 1, 'create', content=conclusion())).json()
            hypothesis = (await command(client, uri, 'conclusions', 2, 'create',
                                        content=conclusion('Unresolved hypotheses'))).json()
            accepted = (await command(client, uri, 'conclusions', 3, 'review', previous,
                                      review='accepted', acknowledge_limitations=True)).json()
            assert (await command(client, uri, 'conclusions', 4, 'review', hypothesis,
                                  review='needs_clarification')).status_code == 422
            amended = (await command(client, uri, 'conclusions', 4, 'review', hypothesis,
                                     review='needs_clarification', note='Request missing baseline.')).json()
            assert (await command(client, uri, 'conclusions', 5, 'edit', hypothesis,
                                  content=conclusion())).headers['x-error-code'] == 'PLAN_RECORD_VERSION_CONFLICT'
            assert (await command(client, uri, 'conclusions', 5, 'edit', amended, content=conclusion(
                'Missing information and limitations'))).status_code == 200
            details = {'description': 'Request the historical log.', 'role': 'Investigation team',
                       'due': '2026-12-14', 'priority': 'High'}
            action = (await command(client, uri, 'actions', 6, 'create', content=details, conclusion_id=previous['id'])).json()
            assert (await plan(client, uri, 7))['actions'][0]['status'] == 'Proposed'
            action = (await command(client, uri, 'actions', 7, 'review', action, review='reviewed',
                                    acknowledge_limitations=True)).json()
            changed = (await command(client, uri, 'conclusions', 8, 'edit', accepted, content=conclusion(
                description='Reworded by the investigator.'))).json()
            data = await plan(client, uri, 9)
            assert data['actions'][0]['relationship'] == 'changed' and data['actions'][0]['review'] == 'reviewed'
            rejected = (await command(client, uri, 'conclusions', 9, 'review', changed, review='rejected')).json()
            assert (await plan(client, uri, 10))['actions'][0]['relationship'] == 'rejected'
            assert (await command(client, uri, 'conclusions', 10, 'remove', rejected)).status_code == 200
            statuses = ['Accepted for investigation', 'In progress', 'Completed', 'Deferred', 'Cancelled', 'Proposed']
            for old_version, status in enumerate(statuses, start=11):
                response = await command(client, uri, 'actions', old_version, 'status', action, status=status)
                assert response.status_code == 200, response.text
                action = response.json()
                row, = (await plan(client, uri, old_version + 1))['actions']
                assert row['status'] == status and row['review'] == 'unreviewed'
                assert row['relationship'] == 'unavailable' and row['conclusion_id'] == rejected['id']
            response = await command(client, uri, 'actions', 17, 'edit', action, content={**details, 'rationale': 'Compare dates.'})
            assert response.status_code == 200, response.text
            action = response.json()
            assert (await plan(client, uri, 18))['actions'][0]['relationship'] == 'unlinked'
            assert (await command(client, uri, 'actions', 18, 'remove', action)).status_code == 200
            assert (await plan(client, uri, 19))['actions'] == []
            events = (await client.get(uri + '/events')).json()['items']
            assert [row['sequence'] for row in events] == list(range(1, len(events) + 1))
            assert [row['previous_id'] for row in events] == [None] + [row['id'] for row in events[:-1]]
            assert [row['kind'] for row in events].count('action_status_changed') == 6
            assert any(row['kind'] == 'action_unlinked' for row in events)

    run_offline(exercise())


def test_auth_schema_concurrency_atomicity_and_read_only(durable_environment, capsys, monkeypatch):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client, api_client(app) as other:
            await login(client, capsys)
            uri = owned_uri((await client.post(PATH, json=CONTENT)).json())
            assert (await other.get(uri + '/plan', params={'expected_version': 1})).status_code == 401
            app.state.auth_store.create_user(User(
                id=str(uuid4()), username='foreign-plan-viewer', password_hash=hash_password('TestPass123$'),
                role='viewer', clearance='L1', created_at=datetime.now(timezone.utc).isoformat(),
            ))
            assert (await other.post('/api/auth/login', json={'username': 'foreign-plan-viewer', 'password': 'TestPass123$'})).status_code == 200
            assert (await other.get(uri + '/plan', params={'expected_version': 1})).status_code == 403
            assert (await command(other, uri, 'conclusions', 1, 'create', content=conclusion())).status_code == 403
            for fields in ({'actor': 'spoof'}, {'id': 'f' * 32}, {'content': conclusion('Invalid')},
                           {'content': conclusion(description='x' * 2001)}, {'expected_record_version': 1}):
                assert (await command(client, uri, 'conclusions', 1, 'create',
                                      **{'content': conclusion(), **fields})).status_code == 422
            attempts = await asyncio.gather(*(command(client, uri, 'conclusions', 1, 'create', content=conclusion(
                'Contradictions and inconsistencies', description=f'Discrepancy {index}')) for index in range(2)))
            assert sorted(reply.status_code for reply in attempts) == [200, 409]
            target = next(reply.json() for reply in attempts if reply.status_code == 200)
            wrong_uri = owned_uri((await client.post(PATH, json=CONTENT)).json())
            assert (await command(client, wrong_uri, 'conclusions', 1, 'edit', target,
                                  content=conclusion())).status_code == 404
            assert (await command(client, wrong_uri, 'actions', 1, 'create', conclusion_id=target['id'],
                                  content={'description': 'Check', 'role': 'Investigator'})).status_code == 404
            assert (await command(client, uri, 'conclusions', 2, 'review', target, review='accepted',
                                  acknowledge_limitations=True)).headers['x-error-code'] == 'PLAN_REVIEW_INELIGIBLE'

            def interrupt(*args):
                raise sqlite3.OperationalError('synthetic event failure')

            with monkeypatch.context() as patch:
                patch.setattr(local_investigation_plan, 'append_investigation_event', interrupt)
                assert (await command(client, uri, 'conclusions', 2, 'edit', target,
                                      content=conclusion())).status_code == 503
            original, = (await plan(client, uri, 2))['conclusions']
            assert original['version'] == 1 and original['content']['category'] == 'Contradictions and inconsistencies'
            assert len((await client.get(uri + '/events')).json()['items']) == 2
            for version, operation in [(2, 'activate'), (3, 'complete'), (4, 'archive')]:
                assert (await client.post(uri + '/transition', json={'expected_version': version,
                                                                    'operation': operation})).status_code == 200
                if version >= 3:
                    assert (await command(client, uri, 'conclusions', version + 1, 'remove',
                                          target)).headers['x-error-code'] == 'INVESTIGATION_READ_ONLY'
                    assert (await plan(client, uri, version + 1))['conclusions'][0]['id'] == target['id']

    run_offline(exercise())

def test_saved_plan_survives_restart_and_enforces_active_record_bound(durable_environment, capsys):
    _, make_app = durable_environment

    async def exercise():
        first = make_app('durable')
        async with first.router.lifespan_context(first), api_client(first) as client:
            await login(client, capsys)
            uri = owned_uri((await client.post(PATH, json=CONTENT)).json())
            store = local_investigation_plan.InvestigationPlanStore(first.state.local_investigations.path)
            owner = first.state.local_viewer_id
            investigation_id = uri.rsplit('/', 1)[-1]
            result = None
            for index in range(30):
                body = local_investigation_plan.ActionMutation.model_validate({
                    'operation': 'create', 'expected_version': index + 1,
                    'content': {'description': f'Collect record {index}', 'role': 'Investigator', 'rationale': 'Check chronology'},
                })
                result = store.mutate(owner, investigation_id, body, [])
            assert result['version'] == 31
            excess = await command(client, uri, 'actions', 31, 'create',
                                   content={'description': 'Extra action', 'role': 'Investigator', 'rationale': 'Check'})
            assert excess.headers['x-error-code'] == 'PLAN_RECORD_LIMIT'
            reviewed = await command(client, uri, 'actions', 31, 'review', result, review='reviewed',
                                     acknowledge_limitations=True)
            assert reviewed.status_code == 200
        second = make_app('durable')
        async with second.router.lifespan_context(second), api_client(second) as client:
            await login(client, capsys)
            data = await plan(client, uri, 32)
            assert len(data['actions']) == 30 and data['conclusions'] == []
            saved = next(row for row in data['actions'] if row['id'] == result['id'])
            assert saved['version'] == 2 and saved['review'] == 'reviewed' and saved['reviewed_by'] == owner
            assert saved['content']['description'] == 'Collect record 29'

    run_offline(exercise())
