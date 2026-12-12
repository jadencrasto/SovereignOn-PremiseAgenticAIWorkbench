"""Model-free registered passage search and revalidation through local ASGI."""

from datetime import datetime, timezone
from uuid import uuid4

import pytest

from backend.auth.models import User
from backend.auth.security import hash_password
from backend.rag.local_documents import project_document
from test_a22_async_offline import run_offline
from test_l2_local_turns import api_client, login, workbench
from test_l9_local_knowledge import remove, upload
from test_l15_local_documents import _pdf
from test_l32_1_local_comparison import ref, register


BASE = '/api/chat/local-knowledge/investigation'


@pytest.mark.parametrize('change', ['replace', 'remove'])
def test_search_and_exact_evidence_revalidation(workbench, capsys, monkeypatch, change):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)

            def forbidden(*_args, **_kwargs):
                raise AssertionError('Investigation must not call a model')

            monkeypatch.setattr(workbench.state.model_router, 'get_provider', forbidden)
            source = await register(client, 'manual.txt', b'P-204 vibration inspection procedure.\nRecord vibration observations.')
            selected = ref(source)
            query = {'query': 'P-204 vibration', 'source': selected}
            response = await client.post(BASE + '/search', json=query)
            assert response.status_code == 200 and response.headers['cache-control'] == 'no-store'
            hit = response.json()['items'][0]
            assert ref(hit['citation']) == selected
            assert hit['citation']['excerpt'] == 'P-204 vibration inspection procedure.'
            assert hit['citation']['line'] == 1
            assert hit['citation']['passage_id'] == f"{source['source_id']}_chunk_0"
            assert hit['reference']['passage'] == 0
            proof = hit['reference']
            read = await client.post(BASE + '/evidence', json={'references': [proof, {**proof, 'excerpt_digest': '0' * 64}]})
            assert read.json()['items'] == [hit, None]
            empty = await client.post(BASE + '/search', json={'query': 'unrelatedzzterm'})
            assert empty.json()['items'] == []
            if change == 'replace':
                mutation = await upload(client, source['label'], b'P-204 vibration observations were updated.', previous=source)
                assert mutation.status_code == 200
            else:
                assert (await remove(client, source)).status_code == 200
            stale = await client.post(BASE + '/search', json=query)
            assert stale.status_code == (409 if change == 'replace' else 404)
            checked = await client.post(BASE + '/evidence', json={'references': [proof]})
            assert checked.json()['items'] == [None]
            assert 'updated' not in checked.text

    run_offline(exercise())


def test_native_evidence_warnings_and_owner_gate(workbench, capsys):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as owner, api_client(workbench) as other:
            await login(owner, capsys)
            corpus = workbench.state.local_knowledge
            document = project_document('pdf', _pdf()).model_copy(update={'warnings': ['PDF_PAGE_OMITTED']})
            source = corpus.register_document(corpus.owner, 'manual.pdf', document)
            found = await owner.post(BASE + '/search', json={'query': 'P-504', 'source': ref(source)})
            hit = found.json()['items'][0]
            assert hit['citation']['document_locator']['page'] == 1
            assert hit['extraction']['status'] == 'partial' and hit['extraction']['warnings']
            private = corpus.register(corpus.owner, 'scoped.txt', b'P-204 private scoped material.', 'text/plain',
                                      attachment_scope=('session', 'generation', 'turn'))
            assert (await owner.post(BASE + '/search', json={'query': 'P-204', 'source': ref(private)})).status_code == 404
            payload = {'references': [hit['reference']]}
            assert (await other.post(BASE + '/evidence', json=payload)).status_code == 401
            workbench.state.auth_store.create_user(User(
                id=str(uuid4()), username='other', password_hash=hash_password('localTest123$'), role='viewer',
                clearance='L1', created_at=datetime.now(timezone.utc).isoformat(),
            ))
            assert (await other.post('/api/auth/login', json={'username': 'other', 'password': 'localTest123$'})).status_code == 200
            assert (await other.post(BASE + '/search', json={'query': 'P-504'})).status_code == 403
            assert (await other.post(BASE + '/evidence', json=payload)).status_code == 403

    run_offline(exercise())
