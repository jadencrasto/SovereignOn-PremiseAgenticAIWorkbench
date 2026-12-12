"""
tests/backend/test_tasks_api.py
--------------------------------
Phase 6 integration tests for the /api/tasks REST endpoints.
"""

import pytest
from fastapi.testclient import TestClient

from pathlib import Path

from backend.config import Settings
from backend.main import create_app
from backend.auth.models import AuthStore, User
from backend.auth.security import SessionManager


@pytest.fixture
def client(tmp_path: Path):
    test_settings = Settings(
        _env_file=None,
        conversation_memory_path=tmp_path / 'memory.json',
        log_dir=tmp_path / 'logs',
        upload_dir=tmp_path / 'uploads',
        sandbox_dir=tmp_path / 'sandbox',
        chroma_persist_dir=tmp_path / 'chromadb',
        local_chat_only=True,
        tasks_dir=tmp_path / "tasks",
        tasks_db_path=tmp_path / "tasks" / "tasks.db",
        auth_enabled=True,
    )
    app = create_app(custom_settings=test_settings)
    store = AuthStore(test_settings.tasks_db_path)
    store.create_user(User(id='dev_admin', username='fixture_admin', password_hash='synthetic',
                          role='admin', clearance='L3', created_at='2026-01-01T00:00:00Z'))
    token, _ = SessionManager(store=store).create_session('dev_admin')
    with TestClient(app) as test_client:
        test_client.headers['Authorization'] = f'Bearer {token}'
        yield test_client


class TestTasksAPI:
    """Test /api/tasks REST endpoints."""

    def test_list_tasks_empty(self, client):
        resp = client.get("/api/tasks")
        assert resp.status_code == 200
        data = resp.json()
        assert "tasks" in data
        assert "total" in data

    def test_get_nonexistent_task_returns_404(self, client):
        resp = client.get("/api/tasks/task_nonexistent_999")
        assert resp.status_code == 404

    def test_task_creation_and_retrieval(self, client):
        # Create a task directly via task manager in app state
        task_manager = client.app.state.task_manager
        task = task_manager.create_task(
            session_id="test_session_123",
            user_request="Perform analysis and create summary",
            user_id='dev_admin',
        )

        resp = client.get(f"/api/tasks/{task.task_id}")
        assert resp.status_code == 200
        data = resp.json()
        assert data["task_id"] == task.task_id
        assert data["session_id"] == ''
        assert data['disclosure']['session'] == 'withheld'
        assert 'Perform analysis' not in resp.text
        assert data["status"] == "pending"

    def test_cancel_task_endpoint(self, client):
        task_manager = client.app.state.task_manager
        task = task_manager.create_task(
            session_id="test_session_cancel",
            user_request="Long running task",
            user_id='dev_admin',
        )

        resp = client.post(f"/api/tasks/{task.task_id}/cancel")
        assert resp.status_code == 200
        data = resp.json()
        assert data["status"] == "cancelled"

    def test_approvals_endpoint(self, client):
        task_manager = client.app.state.task_manager
        approval_manager = client.app.state.approval_manager

        task = task_manager.create_task(
            session_id="test_session_appr",
            user_request="Task with approval",
            user_id='dev_admin',
        )

        appr = approval_manager.request_approval(
            task_id=task.task_id,
            step_id="step_1",
            tool_name="file_write",
            arguments={"filename": "res.txt", "content": "data"},
            risk_level="high",
            reason="Save report",
        )

        resp = client.get(f"/api/tasks/{task.task_id}/approvals")
        assert resp.status_code == 403
        assert 'Save report' not in resp.text
        assert approval_manager.get_pending_for_task(task.task_id).approval_id == appr.approval_id
