"""Exercise graph and artifact boundaries with isolated ASGI state."""

from types import SimpleNamespace
from unittest.mock import Mock

import httpx
import pytest
from fastapi import FastAPI

from backend.api import artifacts, knowledge_graph
from backend.auth.dependencies import get_current_user
from backend.auth.models import User
from backend.graph.service import KnowledgeGraphService
from backend.graph.store import KnowledgeGraphStore
from backend.security import provenance_foundation


def identity(role, clearance):
    return User(id=role, username=role, role=role, clearance=clearance, password_hash='unused',
                created_at='2026-01-01T00:00:00Z')


def client(app):
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test')


@pytest.fixture
def app(tmp_path):
    app = FastAPI()
    app.include_router(knowledge_graph.router)
    app.include_router(artifacts.router)
    app.state.settings = SimpleNamespace(app_env='development', auth_enabled=True,
        allow_legacy_kg_fallback=True, allow_dev_clearance_simulation=True, sandbox_dir=tmp_path)
    app.state.graph_service = KnowledgeGraphService(KnowledgeGraphStore(tmp_path / 'graph.sqlite'))
    app.state.doc_service = Mock()
    return app


@pytest.mark.parametrize(('role', 'clearance', 'requested', 'level', 'classified', 'defects'), [
    ('viewer', 'L1', 'admin', 1, False, False),
    ('operator', 'L2', 'admin', 2, False, True),
    ('admin', 'L3', 'admin', 3, True, True),
    ('admin', 'L1', 'admin', 1, False, False),
    ('admin', 'L3', 'L1', 1, False, False),
    ('viewer', 'L3', 'admin', 1, False, False),
])
async def test_builtin_graph_uses_server_clearance_with_documents_blocked(app, role, clearance,
                                                                    requested, level, classified, defects):
    app.dependency_overrides[get_current_user] = lambda: identity(role, clearance)
    app.state.graph_service.get_full_graph = Mock(side_effect=AssertionError('mixed graph is not a safe source'))
    async with client(app) as http:
        response = await http.get('/api/knowledge-graph', params={'clearance': requested})
    assert response.status_code == 200
    graph = response.json()
    assert (graph['builtin_graph'], graph['graph_service'], graph['document_enrichment']) == (
        'available', 'available', 'blocked')
    assert graph['clearance_level'] == level
    categories = {node['category'] for node in graph['nodes']}
    assert ('classified' in categories) is classified
    assert ('restricted_stub' in categories) is (not classified)
    assert ('defect' in categories) is defects
    assert 'document' not in categories and 'document' not in graph['categories']
    assert all(edge['clearance'] != 'admin' for edge in graph['edges']) or classified
    app.state.doc_service.list_documents.assert_not_called()
    app.state.graph_service.get_full_graph.assert_not_called()


async def test_graph_requires_authentication(app):
    app.state.auth_store = Mock()
    app.state.session_manager = Mock()
    async with client(app) as http:
        assert (await http.get('/api/knowledge-graph')).status_code == 401


async def test_development_simulation_does_not_escalate_clearance(app):
    app.state.settings.auth_enabled = False
    async with client(app) as http:
        result = await http.get('/api/knowledge-graph', params={'clearance': 'admin'},
                                headers={'X-User-Role': 'viewer', 'X-Clearance-Level': 'L3'})
    assert result.status_code == 200 and result.json()['clearance_level'] == 1


async def test_healthy_production_graph_withholds_document_data(app):
    app.state.settings.app_env = 'production'
    app.dependency_overrides[get_current_user] = lambda: identity('admin', 'L3')
    async with client(app) as http:
        response = await http.get('/api/knowledge-graph')
    assert response.status_code == 200
    assert response.json()['document_enrichment'] == 'blocked'
    assert all(node['category'] != 'document' for node in response.json()['nodes'])
    app.state.doc_service.list_documents.assert_not_called()


@pytest.mark.parametrize('environment,fallback,expected', [
    ('development', True, 200), ('development', False, 503), ('production', True, 503),
])
async def test_graph_service_failure_never_enriches_fallback(app, monkeypatch, environment, fallback, expected):
    app.dependency_overrides[get_current_user] = lambda: identity('viewer', 'L1')
    app.state.settings.app_env = environment
    app.state.settings.allow_legacy_kg_fallback = fallback
    app.state.graph_service.topology_available = Mock(side_effect=RuntimeError('synthetic private store detail'))
    monkeypatch.setattr(provenance_foundation, 'document_content_allowed', lambda *_: True)
    async with client(app) as http:
        response = await http.get('/api/knowledge-graph', params={'clearance': 'admin'})
    assert response.status_code == expected
    assert 'synthetic private store detail' not in response.text
    app.state.doc_service.list_documents.assert_not_called()
    if expected == 200:
        graph = response.json()
        assert (graph['graph_service'], graph['builtin_graph'], graph['document_enrichment']) == (
            'unavailable', 'available', 'blocked')
        assert graph['clearance_level'] == 1 and 'document' not in graph['categories']
        assert all(node['category'] != 'document' and 'provenance' not in node for node in graph['nodes'])


async def test_enrichment_requires_per_document_authorization(app, monkeypatch):
    app.dependency_overrides[get_current_user] = lambda: identity('admin', 'L3')
    app.state.doc_service.list_documents.return_value = [
        SimpleNamespace(document_id='allowed', filename='approved.txt', file_type='txt', chunk_count=2),
        SimpleNamespace(document_id='foreign', filename='private.txt', file_type='txt', chunk_count=3),
    ]
    monkeypatch.setattr(provenance_foundation, 'document_content_allowed',
                        lambda source_id=None: source_id in {None, 'allowed'})
    async with client(app) as http:
        result = (await http.get('/api/knowledge-graph', params={'clearance': 'L2'})).json()
    assert result['document_enrichment'] == 'available'
    app.state.doc_service.list_documents.assert_called_once_with(user_clearance='operator')
    assert [node['id'] for node in result['nodes'] if node['category'] == 'document'] == ['DOC_allowed']
    assert any(edge['source'] == 'DOC_allowed' for edge in result['edges'])
    assert 'private.txt' not in str(result) and 'DOC_foreign' not in str(result)


@pytest.mark.parametrize('role,clearance', [('viewer', 'L1'), ('operator', 'L2'), ('admin', 'L3')])
async def test_protected_artifacts_stay_unavailable_even_to_owner_or_admin(app, role, clearance):
    app.dependency_overrides[get_current_user] = lambda: identity(role, clearance)
    for owner in (role, 'another-owner'):
        (app.state.settings.sandbox_dir / 'legacy.txt').write_text('unverified content')
        app.state.task_store = Mock()
        app.state.task_store.get_artifact.return_value = {'user_id': owner}
        async with client(app) as http:
            assert (await http.get('/api/artifacts')).status_code == 503
            for endpoint in ('/api/artifacts/legacy.txt/preview', '/api/artifacts/legacy.txt'):
                response = await http.get(endpoint)
                assert response.status_code == 404 and 'unverified content' not in response.text
        app.state.task_store.get_artifact.assert_not_called()
