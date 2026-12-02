"""
conftest.py (project root)
--------------------------
Pytest configuration — adds the project root to sys.path so that
'import backend.xxx' works from any test file.
"""

import sys
from pathlib import Path

import pytest

# Insert project root at the beginning of sys.path
ROOT = Path(__file__).parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


@pytest.fixture
def chat_http_request():
    """Provide the ASGI context for tests calling the chat handler directly."""
    from fastapi import FastAPI, Request

    from backend.auth.request_context import request_tools_enabled

    token = request_tools_enabled.set(False)

    def make_request(*, app=None, path='/api/chat', headers=(), receive=None):
        scope = {'type': 'http', 'method': 'POST', 'path': path,
                 'headers': list(headers), 'app': app if app is not None else FastAPI()}
        return Request(scope, receive=receive) if receive is not None else Request(scope)

    try:
        yield make_request
    finally:
        request_tools_enabled.reset(token)


@pytest.fixture
def authenticated_route_app(tmp_path):
    """Compose a route test with real SQLite session authorization."""
    from fastapi import FastAPI

    from backend.agent.conversation_registry import ConversationRegistry
    from backend.agent.memory import ConversationMemory
    from backend.auth.models import AuthStore, User
    from backend.auth.request_context import ClearanceContextMiddleware
    from backend.auth.security import SessionManager
    from backend.config import Settings

    app = FastAPI()
    app.add_middleware(ClearanceContextMiddleware)
    state = app.state
    state.settings = Settings(_env_file=None, app_env='production', auth_enabled=True,
                              SOVEREIGNAI_RUN_PROFILE=None, max_file_size_mb=1,
                              ollama_base_url='http://127.0.0.1:11434')
    state.upload_dir = tmp_path / 'uploads'
    state.auth_store = AuthStore(tmp_path / 'auth.sqlite')
    state.session_manager = SessionManager(state.auth_store)
    state.auth_store.create_user(User(id='route-operator', username='route-operator',
                                      role='operator', clearance='L1', password_hash='unused',
                                      created_at='2026-01-01T00:00:00Z'))
    token, _ = state.session_manager.create_session('route-operator')
    memory = ConversationMemory(tmp_path / 'memory.json',
                                security_registry=ConversationRegistry(tmp_path / 'registry.sqlite'))
    return app, {'Authorization': f'Bearer {token}'}, memory


@pytest.fixture
def checked_chat_models():
    """Supply the observations a completed synthetic provider check would record."""
    import time
    from types import SimpleNamespace

    from backend.health.capabilities import ModelObservation, loopback_tags_url
    from backend.health.routes import _identity

    def configure(state):
        router = SimpleNamespace(
            resolve_model=lambda _: ('ollama', 'synthetic-chat'),
            configured_model_id=lambda role: f'ollama/synthetic-{role}',
            _config={'models': {'ollama/synthetic-chat': {'capabilities': ['chat']},
                                'ollama/synthetic-vision': {'capabilities': ['vision']}}},
        )
        state.model_router = router
        state.startup_complete = True
        observed = time.monotonic()
        models = ('synthetic-chat:latest', 'synthetic-vision:latest')
        digest = 'a' * 64
        state.model_observation = (
            loopback_tags_url(state.settings.ollama_base_url), observed,
            ModelObservation('available', 'inventory_observed', models, tuple((name, digest) for name in models)),
        )
        state.inference_observation = (_identity(state, 'ollama/synthetic-chat'), observed, True, digest)
        state.vision_observation = (_identity(state, 'ollama/synthetic-vision', 'vision'), observed, True, digest)
        return router

    return configure
