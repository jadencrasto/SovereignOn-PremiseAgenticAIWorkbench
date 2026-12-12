from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from threading import Event
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.auth import routes
from backend.auth.models import AuthStore, User
from backend.auth.security import BruteForceProtector, SessionManager, hash_password
from backend.config import Settings


ORIGINAL = 'synthetic-original-password'
REPLACEMENT = 'synthetic-replacement-password'
CSRF = {'X-Requested-With': 'XMLHttpRequest'}


def application(store):
    app = FastAPI()
    app.include_router(routes.router)
    app.state.settings = Settings(_env_file=None, auth_enabled=True, app_env='production')
    app.state.auth_store = store
    app.state.session_manager = SessionManager(store)
    app.state.brute_force_protector = BruteForceProtector(store)
    return app


@pytest.fixture
def store(tmp_path):
    database = AuthStore(tmp_path / 'isolated-auth.sqlite3')
    for identity, role, clearance in (
        ('test-owner', 'operator', 'L2'), ('test-admin', 'admin', 'L3'), ('test-other', 'viewer', 'L1'),
    ):
        database.create_user(User(
            id=identity, username=identity, role=role, clearance=clearance,
            password_hash=hash_password(ORIGINAL), created_at=datetime.now(timezone.utc).isoformat(),
            must_change_password=identity == 'test-owner',
        ))
    return database


@pytest.fixture
def app(store):
    return application(store)


def browser(app):
    return TestClient(app, base_url='https://workbench.test')


def login(client, identity='test-owner', password=ORIGINAL):
    return client.post('/api/auth/login', json={'username': identity, 'password': password})


def bearer(response):
    assert response.status_code == 200
    assert 'password_hash' not in response.json()['user']
    return {'Authorization': 'Bearer ' + response.json()['token']}


def me(client, headers=None):
    return client.get('/api/auth/me', headers=headers)


def change(client, headers):
    return client.post('/api/auth/change-password', headers=headers,
                       json={'current_password': ORIGINAL, 'new_password': REPLACEMENT})


def reset(client, headers, password=REPLACEMENT, identity='test-owner', **extra):
    return client.patch(f'/api/auth/users/{identity}', headers=headers,
                        json={'password': password, **extra})


@pytest.mark.parametrize('transport', ['cookie', 'bearer'])
def test_self_change_requires_fresh_authentication_in_every_browser(app, transport):
    first, second, other, replay = (browser(app) for _ in range(4))
    old_first, old_second = bearer(login(first)), bearer(login(second))
    bearer(login(other, 'test-other'))
    assert me(first).status_code == me(second).status_code == 200
    headers = CSRF if transport == 'cookie' else old_first
    response = change(first, headers)
    assert response.status_code == 200
    assert 'Sign in again' in response.json()['message']
    assert 'Max-Age=0' in response.headers['set-cookie']
    assert me(first).status_code == me(second).status_code == 401
    for old in (old_first, old_second):
        assert me(replay, old).status_code == me(replay, old).status_code == 401
        assert replay.post('/api/auth/logout', headers=old).status_code == 401
    assert me(other).status_code == 200
    assert login(first).status_code == 401
    new = bearer(login(first, password=REPLACEMENT))
    assert me(first).json()['must_change_password'] is False
    assert me(replay, new).json()['clearance'] == 'L2'
    assert first.post('/api/auth/logout', headers=CSRF).status_code == 200
    assert me(replay, new).status_code == 401


def test_admin_reset_is_target_scoped_and_repeatable(app):
    admin, first, second, other, replay = (browser(app) for _ in range(5))
    admin_token = bearer(login(admin, 'test-admin'))
    old_first, old_second = bearer(login(first)), bearer(login(second))
    other_token = bearer(login(other, 'test-other'))
    assert me(first).status_code == me(second).status_code == 200
    assert reset(admin, CSRF, identity='test-admin').status_code == 400
    assert reset(other, CSRF).status_code == 403
    assert me(first).status_code == me(second).status_code == 200
    response = reset(admin, CSRF)
    assert response.status_code == 200 and 'password_hash' not in response.json()
    for client, token in ((first, old_first), (second, old_second)):
        assert me(client).status_code == me(replay, token).status_code == 401
    assert login(first).status_code == 401
    replacement_token = bearer(login(first, password=REPLACEMENT))
    assert me(first).status_code == 200
    assert reset(replay, admin_token, ORIGINAL).status_code == 200
    assert me(first).status_code == me(replay, replacement_token).status_code == 401
    assert me(admin).status_code == me(replay, admin_token).status_code == 200
    assert me(other).status_code == me(replay, other_token).status_code == 200
    assert login(second, password=REPLACEMENT).status_code == 401
    bearer(login(second))
    assert me(second).status_code == 200


@pytest.mark.parametrize('operation', ['change', 'reset'])
@pytest.mark.parametrize('statement', ['UPDATE OF password_hash ON users', 'DELETE ON sessions'])
def test_password_and_revocation_roll_back_together(app, store, operation, statement):
    target, admin, other = (browser(app) for _ in range(3))
    old = bearer(login(target))
    bearer(login(admin, 'test-admin'))
    bearer(login(other, 'test-other'))
    conn = store._connect()
    try:
        conn.execute(f"""CREATE TRIGGER reject_change BEFORE {statement}
                         BEGIN SELECT RAISE(ABORT, 'synthetic storage failure'); END""")
        conn.commit()
    finally:
        conn.close()
    response = change(target, CSRF) if operation == 'change' else reset(admin, CSRF, role='viewer')
    assert response.status_code == 503
    assert 'synthetic storage failure' not in response.text
    assert 'set-cookie' not in response.headers
    assert me(target, old).json()['role'] == 'operator'
    assert me(admin).status_code == me(other).status_code == 200
    assert login(browser(app), password=REPLACEMENT).status_code == 401
    bearer(login(browser(app)))


def test_login_verified_before_reset_cannot_insert_a_session(app, store, tmp_path, monkeypatch):
    admin, owner = browser(app), browser(app)
    bearer(login(admin, 'test-admin'))
    old = bearer(login(owner))
    other_app = application(AuthStore(tmp_path / 'isolated-auth.sqlite3', initialize=False))
    verified, resume = Event(), Event()
    verify = routes.verify_password

    def pause_after_verify(password, hashed):
        valid = verify(password, hashed)
        if valid and password == ORIGINAL:
            verified.set()
            assert resume.wait(10)
        return valid

    monkeypatch.setattr(routes, 'verify_password', pause_after_verify)
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(login, browser(other_app))
        try:
            assert verified.wait(10)
            assert reset(admin, CSRF).status_code == 200
        finally:
            resume.set()
        response = pending.result(timeout=10)
    assert response.status_code == 401 and 'set-cookie' not in response.headers
    assert me(owner, old).status_code == 401
    bearer(login(browser(other_app), password=REPLACEMENT))


def test_self_change_cannot_overwrite_a_concurrent_admin_reset(app, monkeypatch):
    admin, owner = browser(app), browser(app)
    bearer(login(admin, 'test-admin'))
    bearer(login(owner))
    verified, resume = Event(), Event()
    hash_new_password = routes.hash_password

    def pause_self_change(password):
        if password == REPLACEMENT:
            verified.set()
            assert resume.wait(10)
        return hash_new_password(password)

    monkeypatch.setattr(routes, 'hash_password', pause_self_change)
    reset_password = 'synthetic-admin-reset-password'
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(change, owner, CSRF)
        try:
            assert verified.wait(10)
            assert reset(admin, CSRF, reset_password).status_code == 200
        finally:
            resume.set()
        assert pending.result(timeout=10).status_code == 401
    assert login(owner, password=REPLACEMENT).status_code == 401
    bearer(login(owner, password=reset_password))


@pytest.mark.parametrize('timeout', ['idle', 'absolute'])
def test_expiry_still_rejects_cookie_and_bearer(app, timeout):
    clock = datetime.now(timezone.utc)
    manager = app.state.session_manager = SessionManager(
        app.state.auth_store, idle_timeout_seconds=30 if timeout == 'idle' else 120,
        absolute_timeout_seconds=30 if timeout == 'absolute' else 120,
    )
    cookie = browser(app)
    with patch('backend.auth.security.datetime', wraps=datetime) as controlled_clock:
        controlled_clock.now.return_value = clock
        token = bearer(login(cookie))
        assert me(cookie).status_code == 200
        controlled_clock.now.return_value = clock + timedelta(seconds=31)
        assert me(cookie).status_code == me(browser(app), token).status_code == 401
    assert manager is app.state.session_manager


def test_missing_invalid_and_inactive_sessions(app, store):
    target, no_session = browser(app), browser(app)
    token = bearer(login(target))
    assert me(no_session).status_code == 401
    assert me(no_session, {'Authorization': 'Bearer unknown-synthetic-session'}).status_code == 401
    assert store.update_user('test-owner', is_active=False)
    assert me(target).status_code == me(no_session, token).status_code == 401
    assert login(target).status_code == 401


def test_validation_rechecks_session_deleted_after_lookup(app, store, tmp_path, monkeypatch):
    owner, admin, replay = (browser(app) for _ in range(3))
    old = bearer(login(owner))
    bearer(login(admin, 'test-admin'))
    reset_app = application(AuthStore(tmp_path / 'isolated-auth.sqlite3', initialize=False))
    admin_token = bearer(login(browser(reset_app), 'test-admin'))
    get_session = store.get_session

    def read_before_reset(token_hash):
        session = get_session(token_hash)
        assert reset(browser(reset_app), admin_token).status_code == 200
        return session

    monkeypatch.setattr(store, 'get_session', read_before_reset)
    assert me(replay, old).status_code == 401
