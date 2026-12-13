import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from backend.agent import workflow_templates as templates
from backend.api.chat import chat
from backend.rag.local_knowledge import KnowledgeConflict, LocalKnowledge
from backend.schemas.chat import ChatRequest
from test_l2_local_turns import api_client, login, new_turn, workbench
from test_l18_local_workflow import source


ROUTE = '/api/chat/workflow-templates'


def test_standard_chat_rejects_template_markers_before_execution():
    standard = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(settings=SimpleNamespace(is_local_dev=False))))
    for field in ('workflow_template', 'template_id'):
        with pytest.raises(HTTPException) as error:
            asyncio.run(chat(ChatRequest(message='Question', **{field: None}), standard, None, None, None))
        assert error.value.status_code == 403


def reference(row):
    return {key: row[key] for key in ('source_id', 'revision', 'digest')}


def test_catalog_is_closed_versioned_and_validated():
    one, two = templates.CATALOG
    assert (one.id, one.version, two.id, two.version) == (
        'technical_document_analysis', 1, 'compare_documented_requirements', 1)
    for changes in ({'version': 0}, {'id': 'custom'}, {'stages': ('shell',)}, {'source_count': 2},
                    {'inputs': (one.inputs[0],) * 3}, {'unexpected': True}):
        with pytest.raises(ValidationError):
            templates.Template.model_validate({**one.model_dump(), **changes})
    with pytest.raises(ValueError, match='Duplicate'):
        templates.validated_catalog(one, one)
    assert templates.catalog_projection(False)[0]['availability'] == 'unavailable'


def test_owned_preview_is_read_only_and_blocks_execution(workbench, capsys, monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail('Unexpected execution or persistence during template preview')

    async def verify():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            assert (await client.get(ROUTE)).status_code in (401, 403)
            await login(client, capsys)
            catalog = await client.get(ROUTE)
            assert catalog.status_code == 200
            assert catalog.headers['cache-control'] == 'no-store'
            first, second = catalog.json()['templates']
            assert first['source_count'] == 1 and second['source_count'] == 2
            a = reference(await source(client, 'a.txt', 'Normal pressure is 8 bar.'))
            b = reference(await source(client, 'b.txt', 'Normal pressure is 9 bar.'))
            turn = await new_turn(client)
            state = workbench.state
            monkeypatch.setattr(state.engine._memory, 'claim_local_turn', forbidden)
            monkeypatch.setattr(state.engine, 'local_chat_stream', forbidden)
            monkeypatch.setattr(state.local_chat_runs, 'start', forbidden)
            monkeypatch.setattr(state.local_drafts, 'save', forbidden)
            body = {'template_id': first['id'], 'version': 1, 'sources': [a], 'question': '  What is the pressure?  '}
            endpoint = ROUTE + '/preview'
            result = await client.post(endpoint, json=body)
            assert result.status_code == 200, result.text
            assert result.json()['state'] == 'preview_only'
            assert result.json()['inputs'] == {'question': 'What is the pressure?'}
            assert reference(result.json()['sources'][0]) == a
            compare = {'template_id': second['id'], 'version': 1, 'sources': [b, a], 'attribute': 'pressure'}
            comparison = await client.post(endpoint, json=compare)
            assert comparison.status_code == 200, comparison.text
            assert [reference(row) for row in comparison.json()['sources']] == [b, a]
            for changes, status in [
                ({'version': 2}, 404),
                ({'question': 'x' * 601}, 422),
                ({'question': None}, 422),
                ({'attribute': 'arbitrary'}, 422),
                ({'sources': [a, b]}, 422),
                ({'sources': [{**a, 'revision': a['revision'] + 1}]}, 409),
                ({'sources': [{**a, 'digest': 'f' * 64}]}, 409),
                ({'stages': ['shell']}, 422),
            ]:
                assert (await client.post(endpoint, json={**body, **changes})).status_code == status
            assert (await client.post(endpoint, json={**compare, 'sources': [a, a]})).status_code == 422
            for payload in ({'workflow_template': None}, {'workflow_template': body}, {'template_id': first['id']}):
                response = await client.post('/api/chat', json={**turn, **payload})
                assert response.status_code in (403, 422)
            assert (await client.post('/api/chat/workflow-preview', json=turn)).status_code == 200
            assert not (await client.get('/api/chat/workflows')).json()['workflows']
            assert not (await client.get(f"/api/chat/sessions/{turn['session_id']}/drafts")).json()['drafts']

    asyncio.run(verify())


def test_source_validation_fails_closed(monkeypatch):
    corpus = LocalKnowledge('owner')
    row = corpus.register('owner', 'manual.txt', b'Normal pressure is 8 bar.', 'text/plain')
    configuration = templates.TemplateConfiguration.model_validate({
        'template_id': templates.CATALOG[0].id, 'version': 1, 'sources': [reference(row)],
        'question': 'What is the pressure?',
    })
    with pytest.raises(templates.PreviewError, match='unavailable'):
        templates.preview_configuration(configuration, corpus, 'another-owner')
    original = corpus.status
    monkeypatch.setattr(corpus, 'status', lambda owner: {**original(owner), 'sources': [
        {**row, 'document': {'format': 'csv'}}]})
    with pytest.raises(templates.PreviewError, match='supported registered'):
        templates.preview_configuration(configuration, corpus, 'owner')
    monkeypatch.setattr(corpus, 'status', original)
    corpus.remove('owner', row['source_id'], row['revision'])
    with pytest.raises(templates.PreviewError, match='explicitly reselect'):
        templates.preview_configuration(configuration, corpus, 'owner')
    row = corpus.register('owner', 'manual.txt', b'Normal pressure is 8 bar.', 'text/plain')
    configuration = configuration.model_copy(update={'sources': (templates.Revision.model_validate(reference(row)),)})

    def changed(*args):
        raise KnowledgeConflict('Source changed')

    monkeypatch.setattr(corpus, 'check_scope', changed)
    with pytest.raises(templates.PreviewError, match='explicitly reselect'):
        templates.preview_configuration(configuration, corpus, 'owner')
    monkeypatch.setattr(templates, 'CATALOG', (templates.CATALOG[0].model_copy(update={'deprecated': True}),))
    with pytest.raises(templates.PreviewError, match='unavailable for preview'):
        templates.preview_configuration(configuration, corpus, 'owner')
