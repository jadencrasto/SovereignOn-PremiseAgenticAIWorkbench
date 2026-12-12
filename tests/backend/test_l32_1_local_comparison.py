"""Exercise exact local source comparisons without listeners or inference."""

from dataclasses import replace
from datetime import datetime, timezone
from uuid import uuid4

import pytest

from backend.auth.models import User
from backend.auth.security import hash_password
from backend.multimodal.text_file import TextFileError
from backend.rag import local_comparison
from backend.rag.local_documents import project_document
from backend.rag.local_knowledge import LocalKnowledge
from test_a22_async_offline import run_offline
from test_l2_local_turns import api_client, login, workbench
from test_l9_local_knowledge import remove, upload
from test_l15_local_documents import _docx, _pdf, _xlsx


PATH = '/api/chat/local-knowledge/compare'


def ref(source):
    return {key: source[key] for key in ('source_id', 'revision', 'digest')}


async def register(client, name, text):
    response = await upload(client, name, text)
    assert response.status_code == 201
    return response.json()


def test_compare_exact_revisions_with_added_removed_and_modified_lines(workbench, capsys):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            first = await register(client, 'before.txt',
                                   b'Obsolete note\nStart\nREQ-17: Do not exceed -2.50 bar.\nEnd')
            second = await register(client, 'after.md',
                                    b'Start\nREQ-17: Do exceed -2.5 psi.\nEnd\nRecord values.')
            pair = {'first': ref(first), 'second': ref(second)}
            response = await client.post(PATH, json=pair)
            assert response.status_code == 200 and response.headers['cache-control'] == 'no-store'
            result = response.json()
            assert ref(result['first']) == pair['first'] and ref(result['second']) == pair['second']
            assert result['first']['format'] == 'txt' and result['second']['format'] == 'md'
            assert result['unchanged_lines'] == 2
            assert [change['kind'] for change in result['changes']] == ['removed', 'modified', 'added']
            assert result['changes'][1]['first'] == [{'line': 3, 'text': 'REQ-17: Do not exceed -2.50 bar.'}]
            assert result['changes'][1]['second'] == [{'line': 2, 'text': 'REQ-17: Do exceed -2.5 psi.'}]
            invalid = [
                {**pair['first'], 'source_id': 'bad'},
                {**pair['first'], 'revision': 0},
                {**pair['first'], 'revision': '1'},
            ]
            for bad in invalid:
                assert (await client.post(PATH, json={**pair, 'first': bad})).status_code == 422
            assert (await client.post(PATH, json={**pair, 'first': pair['second']})).status_code == 422
            assert (await client.post(PATH, json={**pair, 'first': {**pair['first'], 'digest': '0' * 64}})).status_code == 409
            assert (await client.post(PATH, json={**pair, 'first': {**pair['first'], 'source_id': '0' * 32}})).status_code == 404
            assert (await upload(client, 'empty.txt', b'')).status_code == 422

    run_offline(exercise())


def test_identical_extracted_content_and_empty_comparison_input():
    corpus = LocalKnowledge('owner')
    source = corpus.register('owner', 'first.txt', b'Original.', 'text/plain')
    index = corpus._sources[source['source_id']]
    result = local_comparison.compare_extracted_sources(index, replace(index, id=uuid4().hex))
    assert result['changes'] == [] and result['unchanged_lines'] == 1
    with pytest.raises(TextFileError, match='no comparable text'):
        local_comparison.compare_extracted_sources(index, replace(index, text='', passages=()))


def test_exact_native_locators_and_extraction_limits(workbench, capsys):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            ref_text = ref(await register(client, 'before.txt', b'Inspect equipment.'))
            corpus = workbench.state.local_knowledge
            for label, data, locator in [('word.docx', _docx(), 'paragraph'), ('manual.pdf', _pdf(), 'page')]:
                document = project_document(label.rsplit('.', 1)[1], data)
                imported = corpus.register_document(corpus.owner, label, document)
                response = await client.post(PATH, json={'first': ref_text, 'second': ref(imported)})
                assert response.status_code == 200, response.text
                lines = [line for change in response.json()['changes'] for line in change['second']]
                assert any(locator in row.get('document_locator', {}) and row['text'] for row in lines)
            xlsx = corpus.register_document(corpus.owner, 'register.xlsx', project_document('xlsx', _xlsx()))
            assert (await client.post(PATH, json={'first': ref_text, 'second': ref(xlsx)})).status_code == 422
            many_lines = await register(client, 'long.txt', b'A\n' * 513)
            assert (await client.post(PATH, json={'first': ref_text, 'second': ref(many_lines)})).status_code == 422
            partial = corpus.register_document(corpus.owner, 'partial.pdf', document.model_copy(update={
                'warnings': ['PDF_PAGE_OMITTED'], 'content_sha256': '0' * 64,
            }))
            denied = await client.post(PATH, json={'first': ref_text, 'second': ref(partial)})
            assert denied.status_code == 422 and 'complete extraction' in denied.json()['detail']

    run_offline(exercise())


@pytest.mark.parametrize('operation', ['replace-before', 'remove-before', 'replace-during', 'remove-during'])
def test_source_changes_reject_the_old_pair(workbench, capsys, monkeypatch, operation):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            first = await register(client, 'before.txt', b'Original.')
            second = await register(client, 'after.txt', b'Revised.')
            pair = {'first': ref(first), 'second': ref(second)}
            if operation.endswith('before'):
                if operation.startswith('replace'):
                    updated = await upload(client, first['label'], b'New revision.', previous=first)
                    assert updated.status_code == 200
                else:
                    assert (await remove(client, first)).status_code == 200
            else:
                compare = local_comparison.compare_extracted_sources
                corpus = workbench.state.local_knowledge

                def change_during_comparison(before, after):
                    result = compare(before, after)
                    if operation.startswith('replace'):
                        corpus.register(corpus.owner, before.label, b'New revision.', 'text/plain',
                                        source_id=before.id, revision=before.revision)
                    else:
                        corpus.remove(corpus.owner, before.id, before.revision)
                    return result

                monkeypatch.setattr(local_comparison, 'compare_extracted_sources', change_during_comparison)
            stale = await client.post(PATH, json=pair)
            assert stale.status_code == (409 if operation.startswith('replace') else 404)
            assert 'changes' not in stale.json() and 'Original.' not in stale.text
            if operation == 'replace-before':
                fresh = await client.post(PATH, json={**pair, 'first': ref(updated.json())})
                assert fresh.status_code == 200 and fresh.json()['first']['revision'] == first['revision'] + 1

    run_offline(exercise())


def test_comparison_requires_the_local_owner_and_public_registration(workbench, capsys):
    async def exercise():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as owner, api_client(workbench) as outsider:
            await login(owner, capsys)
            first = await register(owner, 'before.txt', b'Private owner content.')
            second = await register(owner, 'after.txt', b'New private content.')
            pair = {'first': ref(first), 'second': ref(second)}
            assert (await outsider.post(PATH, json=pair)).status_code == 401
            workbench.state.auth_store.create_user(User(
                id=str(uuid4()), username='other', password_hash=hash_password('localTest123$'),
                role='viewer', clearance='L1', created_at=datetime.now(timezone.utc).isoformat(),
            ))
            assert (await outsider.post('/api/auth/login', json={
                'username': 'other', 'password': 'localTest123$',
            })).status_code == 200
            denied = await outsider.post(PATH, json=pair)
            assert denied.status_code == 403 and 'Private owner content' not in denied.text
            corpus = workbench.state.local_knowledge
            scoped = corpus.register(corpus.owner, 'scoped.txt', b'Conversation-scoped content.', 'text/plain',
                                     attachment_scope=('session', 'generation', 'turn'))
            denied_scoped = await owner.post(PATH, json={**pair, 'first': ref(scoped)})
            assert denied_scoped.status_code == 404 and 'Conversation-scoped content' not in denied_scoped.text

    run_offline(exercise())
