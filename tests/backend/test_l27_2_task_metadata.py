"""Owner metadata contract using real session authorization and synthetic SQLite data."""
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from backend.agent.approval import ApprovalManager
from backend.agent.planner import AgentPlan, PlanStep
from backend.agent.task import TaskManager
from backend.agent.task_store import TaskStore
from backend.auth.models import AuthStore, User
from backend.auth.security import SessionManager
from backend.config import Settings
from backend.main import create_app


@pytest.fixture
def task_api(tmp_path):
    cfg = Settings(_env_file=None, auth_enabled=True, tasks_db_path=tmp_path/'tasks.db',
                   conversation_memory_path=tmp_path/'memory.json', log_dir=tmp_path/'logs')
    app = create_app(cfg)
    store = TaskStore(cfg.tasks_db_path)
    manager = TaskManager(store)
    auth = AuthStore(cfg.tasks_db_path)
    sessions = SessionManager(store=auth)
    headers = {}
    for role in ('viewer', 'operator', 'admin'):
        auth.create_user(User(id=role, username=role, password_hash='synthetic', role=role,
                              clearance='L1', created_at='2026-01-01T00:00:00Z'))
        token, _ = sessions.create_session(role)
        headers[role] = {'Authorization': f'Bearer {token}'}
    app.state.auth_store, app.state.session_manager = auth, sessions
    app.state.task_store, app.state.task_manager = store, manager
    app.state.approval_manager, app.state.engine = ApprovalManager(store), SimpleNamespace()
    # Test the real middleware/routes/auth dependencies without unrelated service startup.
    client = TestClient(app)
    try:
        yield client, store, manager, auth, headers
    finally:
        client.close()


@pytest.mark.parametrize('role', ['viewer', 'operator', 'admin'])
@pytest.mark.parametrize('status', ['pending', 'planning', 'awaiting_approval', 'executing',
                                  'completed', 'failed', 'failed_timeout', 'failed_interrupted', 'cancelled'])
def test_owner_metadata_disclosure_and_actions(task_api, role, status):
    client, store, manager, _, headers = task_api
    task = manager.create_task('SECRET_SESSION', 'SECRET_REQUEST', user_id=role)
    plan = AgentPlan(task_id=task.task_id, objective='SECRET_OBJECTIVE', steps=[
        PlanStep(description='SECRET_DESCRIPTION', tool_name='calculator',
                 arguments={'expression': 'SECRET_ARGUMENT'}, status='completed', result='SECRET_STEP')])
    row = store.get_task(task.task_id)
    store.save_task({**row, 'status': status, 'plan_json': plan.model_dump_json(),
                     'result': 'SECRET_RESULT', 'error': 'SECRET_FILENAME.txt'})
    for path in ('/api/tasks', f'/api/tasks/{task.task_id}'):
        response = client.get(path, headers=headers[role])
        assert response.status_code == 200 and 'SECRET' not in response.text
        data = response.json()['tasks'][0] if path == '/api/tasks' else response.json()
        assert data['metadata_state'] == 'available'
        assert data['session_id'] == data['user_request'] == ''
        assert data['step_count'] == data['completed_steps'] == 1
        assert data['disclosure'] == dict(request='withheld', session='withheld', plan='withheld',
                                         result='withheld', error='withheld', reason='content_unverified')
        active = status in ('pending', 'planning', 'awaiting_approval', 'executing')
        expected = 'permission_denied' if role == 'viewer' else 'available' if active else 'terminal_state'
        assert data['actions']['cancel'] == dict(available=expected == 'available', reason=expected)
        assert data['actions']['approve'] == data['actions']['resume'] == dict(available=False, reason='content_unverified')
    assert manager.get_task(task.task_id).clearance is None


@pytest.mark.parametrize('role', ['viewer', 'operator', 'admin'])
def test_absent_content_owner_scope_legacy_and_invalid_ids(task_api, role):
    client, store, manager, _, headers = task_api
    own = manager.create_task('private', 'secret', user_id=role)
    other = manager.create_task('private', 'secret', user_id='other')
    legacy = manager.create_task('private', 'secret')
    response = client.get(f'/api/tasks/{own.task_id}', headers=headers[role])
    assert response.json()['disclosure']['plan'] == 'absent'
    assert response.json()['disclosure']['result'] == 'absent'
    assert response.json()['disclosure']['error'] == 'absent'
    assert [row['task_id'] for row in client.get('/api/tasks', headers=headers[role]).json()['tasks']] == [own.task_id]
    for task_id in (other.task_id, legacy.task_id, 'SECRET_FILENAME.txt'):
        response = client.get(f'/api/tasks/{task_id}', headers=headers[role])
        assert response.status_code == 404 and response.json()['detail'] == 'Task not found'
        denied = client.post(f'/api/tasks/{task_id}/cancel', headers=headers[role])
        assert denied.status_code == (403 if role == 'viewer' else 404)
    assert manager.get_task(other.task_id).status == manager.get_task(legacy.task_id).status == 'pending'
    # Missing and unverified envelopes both grant only the same safe metadata.
    with store._connect() as conn:
        conn.execute('DELETE FROM task_security_provenance WHERE task_id = ?', (own.task_id,))
    assert client.get(f'/api/tasks/{own.task_id}', headers=headers[role]).json()['plan'] is None


def test_cancel_confirmation_conflict_revoked_and_inactive_sessions(task_api):
    client, _, manager, auth, headers = task_api
    task = manager.create_task('s', 'private', user_id='operator')
    response = client.post(f'/api/tasks/{task.task_id}/cancel', headers=headers['operator'])
    assert response.status_code == 200 and response.json()['status'] == 'cancelled'
    conflict = client.post(f'/api/tasks/{task.task_id}/cancel', headers=headers['operator'])
    assert conflict.status_code == 400 and conflict.headers['X-Error-Code'] == 'TASK_CANCEL_FAILED'
    auth.revoke_all_user_sessions('operator')
    assert client.get('/api/tasks', headers=headers['operator']).status_code == 401
    assert client.post(f'/api/tasks/{task.task_id}/cancel', headers=headers['operator']).status_code == 401
    auth.update_user('viewer', is_active=False)
    assert client.get('/api/tasks', headers=headers['viewer']).status_code == 401
    assert client.get('/api/tasks').status_code == 401


def test_local_dev_still_omits_task_routes(tmp_path):
    (tmp_path/'index.html').write_text('<title>Synthetic frontend</title>')
    app = create_app(Settings(_env_file=None, SOVEREIGNAI_RUN_PROFILE='local_dev'), local_frontend=tmp_path)
    assert all(not route.path.startswith('/api/tasks') for route in app.routes)


def test_malformed_stored_plan_is_withheld_with_unavailable_progress(task_api):
    client, store, manager, _, headers = task_api
    task = manager.create_task('s', 'private', user_id='operator')
    store.save_task({**store.get_task(task.task_id), 'plan_json': 'SECRET_MALFORMED_PLAN'})
    for path in ('/api/tasks', f'/api/tasks/{task.task_id}'):
        response = client.get(path, headers=headers['operator'])
        assert response.status_code == 200 and 'SECRET' not in response.text
        data = response.json()['tasks'][0] if path == '/api/tasks' else response.json()
        assert data['disclosure']['plan'] == 'withheld'
        assert data['step_count'] is None and data['completed_steps'] is None
