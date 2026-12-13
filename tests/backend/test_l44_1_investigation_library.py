"""Offline coverage of server-owned investigation library summaries."""

from datetime import datetime, timezone
from uuid import uuid4

from backend.auth.models import User
from backend.auth.security import hash_password
from test_a22_async_offline import run_offline
from test_l2_local_turns import api_client, login
from test_l3_durable_history import durable_environment
from test_l32_2_change_impact import mock_chat
from test_l41_1_investigations import CONTENT, PATH
from test_l42_1_investigation_plan import command
from test_l42_2_saved_suggestions import prepare, suggestions


def test_library_pagination_literal_search_lifecycle_and_owner_gate(durable_environment, capsys):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as owner, api_client(app) as other:
            assert (await other.get(PATH)).status_code == 401
            await login(owner, capsys)
            for title in ('Pump 100%', 'Motor 1000'):
                created = await owner.post(PATH, json={**CONTENT, 'title': title, 'area': 'Bay North'})
                assert created.status_code == 201
            assert (await owner.post(PATH + '/' + created.json()['id'] + '/transition',
                                     json={'expected_version': 1, 'operation': 'archive'})).status_code == 200
            page = (await owner.get(PATH, params={'limit': 1})).json()
            assert page['items'][0]['title'] == 'Motor 1000' and page['next_offset'] == 1
            assert page['lifecycle_counts'] == {'draft': 1, 'active': 0, 'completed': 0, 'archived': 1}
            page = (await owner.get(PATH, params={'offset': 1, 'limit': 1})).json()
            assert page['items'][0]['title'] == 'Pump 100%' and page['next_offset'] is None
            page = (await owner.get(PATH, params={'lifecycle': 'draft', 'q': '%'})).json()
            assert [row['title'] for row in page['items']] == ['Pump 100%']
            assert not (await owner.get(PATH, params={'lifecycle': 'archived', 'q': '%'})).json()['items']
            assert len((await owner.get(PATH, params={'q': 'bAY noRTH'})).json()['items']) == 2
            for params in ({'q': 'x'*121}, {'limit': 51}, {'offset': 10001}, {'lifecycle': 'invalid'}):
                assert (await owner.get(PATH, params=params)).status_code == 422
            app.state.auth_store.create_user(User(
                id=str(uuid4()), username='other-library-viewer', password_hash=hash_password('TestPass123$'),
                role='viewer', clearance='L1', created_at=datetime.now(timezone.utc).isoformat()))
            assert (await other.post('/api/auth/login', json={'username': 'other-library-viewer',
                                                             'password': 'TestPass123$'})).status_code == 200
            assert (await other.get(PATH)).status_code == 403

    run_offline(exercise())


def test_library_indicators_use_saved_state_and_omit_private_workflow_payloads(durable_environment, capsys, monkeypatch):
    _, make_app = durable_environment

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client:
            await login(client, capsys)
            uri, evidence, body = await prepare(client, historical=True)

            async def chat(request):
                return suggestions(request)

            await command(client, uri, 'conclusions', 3, 'create',
                          content={'description': 'Private investigator detail', 'category': 'Unresolved hypotheses'})
            await command(client, uri, 'actions', 4, 'create',
                          content={'description': 'Private action detail', 'role': 'Investigator', 'rationale': 'Verify'})
            mock_chat(app, monkeypatch, chat)
            response = await client.post(uri + '/suggestions/analyze', json={**body, 'expected_version': 5})
            assert response.status_code == 200, response.text
            assert (await client.post(uri + '/reports', json={'expected_version': 6})).status_code == 200
            summary = await client.get(PATH)
            item, = summary.json()['items']
            assert item['progress'] == {
                'missing_information': True, 'evidence': 2, 'evidence_attention': 0, 'conclusions': 1,
                'conclusion_attention': 1, 'actions': 1, 'action_attention': 1, 'actions_completed': 0,
                'suggestions': 2, 'suggestion_attention': 2, 'report': 'generated',
            }
            for private in ('Private investigator detail', 'Private action detail', evidence[0]['proof']['citation']['excerpt']):
                assert private not in summary.text
            source = evidence[0]['reference']
            corpus = app.state.local_knowledge
            corpus.remove(corpus.owner, source['source_id'], source['revision'])
            await client.get(uri + '/evidence')
            updated, = (await client.get(PATH)).json()['items']
            assert updated['progress']['evidence_attention'] == 1
            assert updated['progress']['report'] == 'stale' and updated['progress']['suggestions'] == 0

    run_offline(exercise())
