"""Offline durable-history migration, ownership and investigation record tests."""

import asyncio
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timezone
from uuid import uuid4

import pytest

from backend import local_history
from backend.auth.models import User
from backend.auth.security import hash_password
from backend.local_dev import new_viewer
from backend.local_investigations import (
    MAX_BODY, InvestigationConflict, InvestigationContent, InvestigationMissing,
    InvestigationStore, InvestigationTransition, InvestigationUpdate,
)
from test_a22_async_offline import run_offline
from test_l2_local_turns import api_client, login
from test_l3_durable_history import durable_environment


PATH = '/api/chat/local-investigations'
CONTENT = {'title': 'Pump P-204', 'problem': 'Reported vibration', 'measurements': '  −02.50 mm/s  ',
           'unknowns': 'Pressure not available', 'template': {'id': 'centrifugal-pump', 'version': 1}}


def test_persistence_restart_and_explicit_lifecycle(durable_environment, capsys):
    root, make_app = durable_environment

    async def exercise():
        first = make_app('durable')
        async with first.router.lifespan_context(first), api_client(first) as client:
            assert (await client.get(PATH)).status_code == 401
            await login(client, capsys)
            created = await client.post(PATH, json=CONTENT)
            assert created.status_code == 201 and created.headers['cache-control'] == 'no-store'
            draft = created.json()
            uri = f'{PATH}/{draft["id"]}'
            assert len(draft['id']) == 32 and draft['lifecycle'] == 'draft'
            assert draft['version'] == 1 and draft['schema_version'] == 1 and draft['transitioned_by'] is None
            assert draft['created_at'].endswith('+00:00') and draft['owner_id'] == first.state.local_viewer_id
            assert (await client.post(uri + '/transition', json={'expected_version': 1, 'operation': 'complete'})).status_code == 409
            updated = await client.put(uri, json={'expected_version': 1, 'content': {**CONTENT, 'notes': 'Investigator note'}})
            assert updated.status_code == 200 and updated.json()['version'] == 2
            assert (await client.put(uri, json={'expected_version': 1, 'content': CONTENT})).json()['detail'] == {
                'message': 'Investigation could not be changed.', 'version': 2, 'lifecycle': 'draft'}

            for version, operation, target in [(2, 'activate', 'active'), (3, 'complete', 'completed')]:
                result = await client.post(uri + '/transition', json={'expected_version': version, 'operation': operation})
                assert result.status_code == 200 and result.json()['lifecycle'] == target
                assert result.json()['transitioned_by'] == draft['owner_id']
            assert (await client.put(uri, json={'expected_version': 4, 'content': CONTENT})).headers['x-error-code'] == 'INVESTIGATION_READ_ONLY'

        second = make_app('durable')
        async with second.router.lifespan_context(second), api_client(second) as client:
            await login(client, capsys)
            saved = (await client.get(uri)).json()
            assert saved['version'] == 4 and saved['lifecycle'] == 'completed'
            assert saved['content']['measurements'] == CONTENT['measurements']
            assert saved['content']['notes'] == 'Investigator note' and saved['content']['area'] is None
            assert [item['id'] for item in (await client.get(PATH + '?lifecycle=completed&limit=1')).json()['items']] == [draft['id']]
            for version, operation, target in [(4, 'reopen', 'active'), (5, 'archive', 'archived')]:
                result = await client.post(uri + '/transition', json={'expected_version': version, 'operation': operation})
                assert result.status_code == 200 and result.json()['lifecycle'] == target
            assert (await client.put(uri, json={'expected_version': 6, 'content': CONTENT})).status_code == 409
            result = await client.post(uri + '/transition', json={'expected_version': 6, 'operation': 'restore'})
            assert result.status_code == 200 and result.json()['lifecycle'] == 'active'
        assert {item.name for item in root.glob('*.sqlite3')} == {'history.sqlite3'}

    run_offline(exercise())


def test_reject_spoofing_and_cross_owner_and_disposable_has_no_saved_records(durable_environment, capsys):
    _, make_app = durable_environment

    async def exercise():
        disposable = make_app('disposable')
        async with disposable.router.lifespan_context(disposable), api_client(disposable) as client:
            await login(client, capsys)
            response = await client.post(PATH, json=CONTENT)
            assert response.status_code == 503 and response.headers['x-error-code'] == 'INVESTIGATION_UNAVAILABLE'
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as owner, api_client(app) as other:
            await login(owner, capsys)
            for field in ('id', 'owner_id', 'created_at', 'version', 'lifecycle', 'evidence'):
                assert (await owner.post(PATH, json={**CONTENT, field: 'forged'})).status_code == 422
            assert (await owner.post(PATH, json={**CONTENT, 'title': ' '})).status_code == 422
            assert (await owner.post(PATH, json={**CONTENT, 'notes': 'x' * 2001})).status_code == 422
            assert (await owner.post(PATH, content=b' ' * (MAX_BODY + 1))).status_code == 413
            assert (await owner.get(PATH + '?limit=51')).status_code == 422
            saved = (await owner.post(PATH, json=CONTENT)).json()
            missing = f'{PATH}/{"e" * 32}'
            assert (await owner.get(missing)).status_code == 404
            second_id = str(uuid4())
            app.state.auth_store.create_user(User(
                id=second_id, username='other-investigator', password_hash=hash_password('TestPass123$'),
                role='viewer', clearance='L1', created_at=datetime.now(timezone.utc).isoformat(),
            ))
            assert (await other.post('/api/auth/login', json={'username': 'other-investigator', 'password': 'TestPass123$'})).status_code == 200
            uri = f'{PATH}/{saved["id"]}'
            assert (await other.get(PATH)).status_code == 403
            assert (await other.get(uri)).status_code == 403
            assert (await other.put(uri, json={'expected_version': 1, 'content': CONTENT})).status_code == 403
            for operation in ('archive', 'restore'):
                assert (await other.post(uri + '/transition', json={'expected_version': 1, 'operation': operation})).status_code == 403
            store = app.state.local_investigations
            assert store.list(second_id, 20, 0).items == []
            with pytest.raises(InvestigationMissing):
                store.get(second_id, saved['id'])
            with pytest.raises(InvestigationMissing):
                store.update(second_id, saved['id'], InvestigationTransition(expected_version=1, operation='archive'))

    run_offline(exercise())


def test_atomic_concurrent_creation_writes_and_transition(durable_environment, capsys):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client:
            await login(client, capsys)
            store = app.state.local_investigations
            owner = app.state.local_viewer_id
            content = InvestigationContent.model_validate(CONTENT)
            with ThreadPoolExecutor(max_workers=2) as pool:
                records = list(pool.map(lambda _: store.create(owner, content), range(2)))
                assert records[0].id != records[1].id
                first = records[0]
                assert all(record.version == 1 for record in records)
                page = store.list(owner, 1, 0)
                assert page.next_offset == 1 and page.items[0].id != store.list(owner, 1, 1).items[0].id

                def attempt(change):
                    try:
                        return store.update(owner, first.id, change).version
                    except InvestigationConflict as exc:
                        return exc.code
                changes = [InvestigationUpdate(expected_version=1, content=content.model_copy(update={'notes': note}))
                           for note in ('one', 'two')]
                assert set(pool.map(attempt, changes)) == {2, 'INVESTIGATION_VERSION_CONFLICT'}
                mixed = [InvestigationUpdate(expected_version=2, content=content),
                         InvestigationTransition(expected_version=2, operation='activate')]
                assert set(pool.map(attempt, mixed)) == {3, 'INVESTIGATION_VERSION_CONFLICT'}
                assert store.get(owner, first.id).version == 3

    run_offline(exercise())


def test_v1_migration_rolls_back_and_can_retry(durable_environment, monkeypatch):
    root, _ = durable_environment
    viewer, _ = new_viewer()
    class Retention:
        def ensure_root(self):
            root.mkdir(exist_ok=True)
    retention = Retention()
    retention.root = root
    history = local_history.LocalHistoryStore(retention, viewer)
    with closing(sqlite3.connect(history.path)) as db, db:
        for table in ('investigation_final_reports', 'investigation_suggestions', 'investigation_suggestion_analyses',
                      'investigation_conclusion_evidence', 'investigation_actions', 'investigation_conclusions',
                      'investigation_snapshots', 'investigation_events', 'investigation_evidence', 'local_investigations'):
            db.execute(f'DROP TABLE {table}')
        db.execute('PRAGMA user_version=1')
        original = db.execute('SELECT id FROM users').fetchone()
    initialize = local_history.initialize_investigations

    def interrupt(conn):
        initialize(conn)
        raise RuntimeError('synthetic interrupted migration')

    monkeypatch.setattr(local_history, 'initialize_investigations', interrupt)
    with pytest.raises(RuntimeError, match='synthetic interrupted'):
        local_history.LocalHistoryStore(retention, viewer)
    with closing(sqlite3.connect(history.path)) as db:
        assert db.execute('PRAGMA user_version').fetchone() == (1,)
        assert db.execute("SELECT name FROM sqlite_schema WHERE name='local_investigations'").fetchone() is None
        assert db.execute('SELECT id FROM users').fetchone() == original
    monkeypatch.setattr(local_history, 'initialize_investigations', initialize)
    local_history.LocalHistoryStore(retention, viewer)
    local_history.LocalHistoryStore(retention, viewer)
    with closing(sqlite3.connect(history.path)) as db:
        assert db.execute('PRAGMA user_version').fetchone() == (6,)
        assert db.execute('SELECT id FROM users').fetchone() == original


def test_malformed_storage_fails_closed_and_failed_update_rolls_back(durable_environment, capsys, monkeypatch):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client:
            await login(client, capsys)
            saved = (await client.post(PATH, json=CONTENT)).json()
            store = app.state.local_investigations
            uri = f'{PATH}/{saved["id"]}'
            from backend import local_investigations
            decode = local_investigations.unpack

            def fail_after_write(row):
                if row[5] == 2:
                    raise ValueError('private storage detail')
                return decode(row)

            with monkeypatch.context() as change:
                change.setattr(local_investigations, 'unpack', fail_after_write)
                failed = await client.put(uri, json={'expected_version': 1, 'content': {**CONTENT, 'notes': 'new'}})
                assert failed.status_code == 503 and 'private storage detail' not in failed.text
            assert (await client.get(uri)).json()['version'] == 1
            with closing(sqlite3.connect(store.path)) as db, db:
                db.execute('UPDATE local_investigations SET content=? WHERE id=?', ('{"private":"record"}', saved['id']))
            for path in (uri, PATH):
                failed = await client.get(path)
                assert failed.status_code == 503 and 'private' not in failed.text

    run_offline(exercise())
