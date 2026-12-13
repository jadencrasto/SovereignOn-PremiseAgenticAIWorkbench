"""Joined source, template execution, durable history and evidence disclosure tests."""

import asyncio
from datetime import datetime, timezone
from hashlib import sha256
from uuid import UUID, uuid4

import pytest
from docx import Document
from openpyxl import Workbook

from backend.agent import local_workflow
from backend.auth.models import User
from backend.auth.security import hash_password
from test_l2_local_turns import api_client, history_path, login, new_turn, parse_events
from test_l3_durable_history import durable_environment
from test_l9_local_knowledge import CORPUS, fixture_selection, remove
from test_l15_local_documents import _bytes, _import, _pdf
from test_l46_1_workflow_templates import reference
from test_l46_2_template_execution import ANALYZE, COMPARE, PREPARE

PDF_POSITION = {'format': 'pdf', 'page': 2, 'block': 1}
SHEET_POSITION = {'format': 'xlsx', 'sheet': 'Operating Register', 'row': 4, 'range': 'A4:C4'}
WORD_POSITION = {'format': 'docx', 'paragraph': 1}


def temperature_sheet(title=SHEET_POSITION['sheet']):
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = title
    sheet.append([])
    sheet.append([])
    sheet.append(['Equipment', 'Condition', 'Temperature (°C)'])
    sheet.append(['P-503', 'Normal', 53])
    return _bytes(workbook)


def temperature_document():
    document = Document()
    document.add_paragraph('P-507 normal operating temperature is 122 °F.')
    return _bytes(document)


async def register(client, filename, content, *, previous=None):
    response = await _import(client, filename, content, previous=previous)
    assert response.status_code == (200 if previous else 201), response.text
    source = response.json()
    assert UUID(source['source_id']).hex == source['source_id']
    assert source['revision'] == (previous['revision'] + 1 if previous else 1)
    assert source['document']['content_sha256'] == sha256(content).hexdigest()
    assert len(bytes.fromhex(source['digest'])) == 32
    assert source['passages'] > 0
    return source


def workflow_path(turn):
    return f"{history_path(turn)}/workflows/{turn['turn_id']}"


async def owned_json(client, path):
    response = await client.get(path)
    assert response.status_code == 200, response.text
    return response.json()


async def prepare_turn(client, turn, template, sources, **inputs):
    refs = list(map(reference, sources))
    config = {'template_id': template, 'version': 1, 'sources': refs, **inputs}
    response = await client.post(PREPARE, json={
        'session_id': turn['session_id'], 'turn_id': turn['turn_id'], 'configuration': config,
    })
    assert response.status_code == 200, response.text
    preview = response.json()
    assert preview['state'] == 'confirmation_required'
    assert (preview['template']['id'], preview['template']['version']) == (template, 1)
    assert list(map(reference, preview['sources'])) == refs
    assert preview['inputs'] == inputs
    assert len(bytes.fromhex(preview['preview'])) == 32
    assert (await owned_json(client, history_path(turn)))['messages'] == []
    return {**turn, 'message': preview['objective'], 'workflow_template': {
        'configuration': config, 'confirmed': True,
        'expires_at': preview['expires_at'], 'preview': preview['preview'],
    }}


async def saved_result(client, turn, template):
    session = await owned_json(client, history_path(turn))
    assert session['session_id'] == turn['session_id']
    prompt, reply = session['messages']
    meta = prompt['turn']
    assert (prompt['role'], prompt['id']) == ('user', turn['turn_id'])
    assert (meta['attempt'], meta['state']) == (1, 'completed')
    assert (reply['role'], reply['id']) == ('assistant', meta['assistant_id'])
    detail = await owned_json(client, workflow_path(turn))
    assert (detail['session_id'], detail['id'], detail['attempt'], detail['state']) == (
        turn['session_id'], turn['turn_id'], 1, 'completed')
    assert meta['template'] == detail['template'] == {'id': template, 'version': 1}
    assert not detail['can_reuse'] and not detail['can_retry'] and not detail['drafts']
    return prompt, reply, detail


def assert_citation(citation, source, locator, excerpt):
    assert reference(citation) == reference(source)
    assert citation['label'] == source['label']
    prefix = f"{source['source_id']}_chunk_"
    assert citation['passage_id'].startswith(prefix)
    assert citation['passage_id'][len(prefix):].isdigit()
    assert citation['document_locator'] == locator
    assert excerpt in citation['excerpt']


async def execute(client, turn):
    response = await client.post('/api/chat', json=turn)
    assert response.status_code == 200, response.text
    events = parse_events(response)
    assert events[-1]['type'] == 'done', response.text


@pytest.mark.parametrize('template', [ANALYZE, COMPARE])
def test_template_document_evidence_survives_reopen_and_respects_revocation(
    durable_environment, capsys, monkeypatch, template,
):
    _, make_app = durable_environment
    analysis = template == ANALYZE
    inputs = {'question': 'What is the P-501 normal pressure?'} if analysis else {'attribute': 'temperature'}
    comparisons = []
    real_compare = local_workflow._compare

    async def observe_compare(engine, run, user, public):
        result = await real_compare(engine, run, user, public)
        comparisons.append((run.turn_id, result[1]))
        return result

    monkeypatch.setattr(local_workflow, '_compare', observe_compare)

    async def reject_stream(*args, **kwargs):
        pytest.fail('Template evidence tests must not call an Ollama stream')

    async def exercise():
        app = make_app('durable')
        async with app.router.lifespan_context(app), api_client(app) as client:
            await login(client, capsys)
            owner = (await owned_json(client, '/api/auth/me'))['id']
            model_calls = fixture_selection(app, monkeypatch)
            monkeypatch.setattr(app.state.model_router.get_provider('ollama'), 'chat_stream', reject_stream)
            if analysis:
                selected = [await register(client, 'limits.pdf', _pdf())]
                distractor = await register(client, 'unselected.pdf', _pdf(99))
            else:
                selected = [await register(client, 'register.xlsx', temperature_sheet()),
                            await register(client, 'other-limit.docx', temperature_document())]
                distractor = await register(client, 'unselected.xlsx', temperature_sheet('Duplicate Reading'))
            assert distractor['source_id'] not in {row['source_id'] for row in selected}

            seed = await new_turn(client)
            command = await prepare_turn(client, seed, template, selected, **inputs)
            await execute(client, command)
            original = await saved_result(client, seed, template)
            prompt, reply, detail = original
            assert not reply['withheld'] and detail['dependencies_current']
            scope = list(map(reference, prompt['turn']['knowledge_scope']['sources']))
            assert scope == list(map(reference, selected))
            receipt = reply['local_knowledge']
            assert receipt['state'] == 'grounded'
            assert list(map(reference, receipt['scope']['sources'])) == scope
            citations = receipt['citations']
            assert {row['source_id'] for row in citations} == {row['source_id'] for row in selected}
            if analysis:
                citation, = citations
                statement = 'P-501 normal pressure is 8 bar.'
                assert_citation(citation, selected[0], PDF_POSITION, statement)
                assert statement in reply['content']
                request, = model_calls
                assert any(row['passage'] == citation['excerpt'] for row in request['evidence'])
                assert '99 bar' not in str(request) and '99 bar' not in reply['content']
                assert not comparisons
            else:
                by_source = {row['source_id']: row for row in citations}
                sheet, word = (by_source[row['source_id']] for row in selected)
                assert_citation(sheet, selected[0], SHEET_POSITION, '53')
                assert_citation(word, selected[1], WORD_POSITION, '122 °F')
                fields = receipt['coverage'][0]['fields']
                cell, = [f for f in fields if f['citation'] == sheet['number']]
                assert cell['document_locator']['cell'] == 'C4'
                assert {row['value'] for row in fields} == {'53', '122 °F'}
                assert '(53) is greater than P-507 (122 °F)' in reply['content']
                assert 'using the local converter' in reply['content']
                (compared_turn, [conversion]), = comparisons
                assert compared_turn == seed['turn_id']
                assert (conversion.first_citation, conversion.second_citation) == (sheet['number'], word['number'])
                assert (conversion.conversion.value, conversion.conversion.result) == (122, 50)
                assert not model_calls

            if not analysis:
                missing = await register(client, 'no-temperature.pdf', _pdf())
                missing_seed = await new_turn(client)
                await execute(client, await prepare_turn(client, missing_seed, template,
                                                        [selected[0], missing], **inputs))
                _, missing_reply, _ = await saved_result(client, missing_seed, template)
                missing_receipt = missing_reply['local_knowledge']
                assert missing_receipt['state'] == 'partial'
                assert missing_receipt['coverage'][0]['state'] == 'incomplete'
                assert [reference(c) for c in missing_receipt['citations']] == [reference(selected[0])]
                assert 'Only one source supplies cited evidence' in missing_reply['content']
                assert not any(order in missing_reply['content'] for order in
                               ('is greater than', 'is less than', ' equals ', 'using the local converter'))
                assert not comparisons[-1][1] and not model_calls

        reopened = make_app('durable')
        async with reopened.router.lifespan_context(reopened), api_client(reopened) as client:
            await login(client, capsys)
            assert (await owned_json(client, '/api/auth/me'))['id'] == owner
            unexpected = []

            def forbid_operation(name):
                def forbidden(*args, **kwargs):
                    unexpected.append(name)
                    raise AssertionError(f'Unexpected {name}')
                return forbidden

            state = reopened.state
            provider = state.model_router.get_provider('ollama')
            monkeypatch.setattr(provider, 'chat', forbid_operation('model completion'))
            monkeypatch.setattr(provider, 'chat_stream', forbid_operation('model stream'))
            monkeypatch.setattr(state.engine._memory, 'claim_local_turn', forbid_operation('turn claim'))
            monkeypatch.setattr(state.local_chat_runs, 'start', forbid_operation('dispatch'))
            monkeypatch.setattr(local_workflow, '_compare', forbid_operation('comparison'))

            assert await saved_result(client, seed, template) == original
            stale_seed = await new_turn(client)
            stale = await prepare_turn(client, stale_seed, template, selected, **inputs)
            assert (await client.get(workflow_path({**stale_seed, 'turn_id': seed['turn_id']}))).status_code == 404
            assert (await client.get(workflow_path({**seed, 'turn_id': str(uuid4())}))).status_code == 404

            username, password = 'other-l47-viewer', 'Synthetic47Password!'
            state.auth_store.create_user(User(id=str(uuid4()), username=username, role='viewer', clearance='L1',
                                              password_hash=hash_password(password),
                                              created_at=datetime.now(timezone.utc).isoformat()))
            async with api_client(reopened) as other:
                result = await other.post('/api/auth/login', json={'username': username, 'password': password})
                assert result.status_code == 200, result.text
                assert (await owned_json(other, '/api/auth/me'))['id'] != owner
                for path in (history_path(seed), workflow_path(seed), CORPUS):
                    denied = await other.get(path)
                    assert denied.status_code in (403, 404), denied.text
                    assert reply['id'] not in denied.text and citations[0]['excerpt'] not in denied.text

            first = selected[0]
            if analysis:
                updated = await register(client, first['label'], _pdf(10), previous=first)
                assert updated['source_id'] == first['source_id'] and updated['digest'] != first['digest']
                replacement = await register(client, 'matching-replacement.pdf', _pdf())
                assert replacement['source_id'] != first['source_id']
            else:
                removed = await remove(client, first)
                assert removed.status_code == 200, removed.text
                inventory = (await owned_json(client, CORPUS))['sources']
                assert distractor in inventory and first not in inventory

            verdict = await client.post('/api/chat', json=stale)
            assert verdict.status_code == 409 and 'selected revision' in verdict.text, verdict.text
            assert (await owned_json(client, history_path(stale_seed)))['messages'] == []
            assert (await client.get(workflow_path(stale_seed))).status_code == 404

            saved_prompt, withheld, stale_detail = await saved_result(client, seed, template)
            assert saved_prompt['turn']['knowledge_scope_stale']
            assert withheld['id'] == reply['id'] and withheld['withheld']
            assert withheld['local_knowledge'] == {'state': 'unavailable', 'citations': []}
            assert withheld['content'] == '[Response withheld: source access cannot be verified.]'
            assert not stale_detail['dependencies_current']
            assert [(item['id'], item['revision'], item['current']) for item in stale_detail['sources']] == [
                (item['source_id'], item['revision'], index != 0) for index, item in enumerate(selected)
            ]
            assert unexpected == []

    asyncio.run(exercise())
