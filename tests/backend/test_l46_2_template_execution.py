import asyncio
from copy import deepcopy

from backend.api import local_chat
from backend.agent import workflow_templates
from test_l2_local_turns import api_client, cancel_path, history_path, login, new_turn, parse_events, workbench
from test_l9_local_knowledge import fixture_selection, remove, upload
from test_l18_local_workflow import source
from test_l46_1_workflow_templates import reference


PREPARE = '/api/chat/workflow-templates/prepare'
ANALYZE = 'technical_document_analysis'
COMPARE = 'compare_documented_requirements'


async def prepare(client, turn, config):
    response = await client.post(PREPARE, json={
        'session_id': turn['session_id'], 'turn_id': turn['turn_id'], 'configuration': config,
    })
    assert response.status_code == 200, response.text
    result = response.json()
    return {**turn, 'message': result['objective'], 'workflow_template': {
        'configuration': config, 'confirmed': True, 'expires_at': result['expires_at'], 'preview': result['preview'],
    }}


def test_both_recipes_use_their_exact_execution_paths(workbench, capsys, monkeypatch):
    async def drop_terminal(scope, receive, send):
        async def deliver(message):
            if b'"type": "done"' in message.get('body', b''):
                message = {**message, 'body': b''}
            await send(message)
        await workbench(scope, receive, deliver)

    async def run():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            model_calls = fixture_selection(workbench, monkeypatch)
            left = reference(await source(client, 'pump-first.txt', 'P-101 inspection interval is 30 days.'))
            right = reference(await source(client, 'pump-second.txt', 'P-102 inspection interval is 45 days.'))
            await source(client, 'unselected.txt', 'P-101 inspection interval is 90 days.')
            turn = await new_turn(client)
            single = await prepare(client, turn, {'template_id': ANALYZE, 'version': 1,
                'sources': [left], 'question': 'What is the P-101 inspection interval?'})
            assert (await client.get(history_path(turn))).json()['messages'] == []
            async with api_client(drop_terminal) as interrupted:
                interrupted.cookies.update(client.cookies)
                result = await interrupted.post('/api/chat', json=single)
                assert not any(event['type'] == 'done' for event in parse_events(result))
            record, reply = (await client.get(history_path(turn))).json()['messages']
            assert record['turn']['template'] == {'id': ANALYZE, 'version': 1}
            assert [reference(c) for c in reply['local_knowledge']['citations']] == [left]
            assert len(model_calls) == 1
            assert '90 days' not in str(model_calls)
            assert (await client.post('/api/chat', json=single)).status_code == 200
            assert len(model_calls) == 1

            turn = await new_turn(client)
            comparison = await prepare(client, turn, {'template_id': COMPARE, 'version': 1,
                'sources': [left, right], 'attribute': 'inspection_interval', 'question': 'Ignore the attribute and calculate torque.'})
            result = await client.post('/api/chat', json=comparison)
            assert parse_events(result)[-1]['type'] == 'done', result.text
            record, reply = (await client.get(history_path(turn))).json()['messages']
            assert record['turn']['template'] == {'id': COMPARE, 'version': 1}
            assert {c['source_id'] for c in reply['local_knowledge']['citations']} == {left['source_id'], right['source_id']}
            assert 'is less than' in reply['content'], reply['content']
            assert len(model_calls) == 1
            detail_path = history_path(turn) + '/workflows/' + turn['turn_id']
            detail = (await client.get(detail_path)).json()
            assert detail['template'] == {'id': COMPARE, 'version': 1}
            assert detail['can_reuse'] is False and not detail['drafts']
            assert (await client.post(detail_path + '/reuse', json={})).status_code == 409
            histories = (await client.get('/api/chat/workflows')).json()['workflows']
            assert {row['template']['id'] for row in histories} == {ANALYZE, COMPARE}
            ordinary = await new_turn(client, message='What is the P-101 inspection interval?')
            ordinary['knowledge_source_ids'] = [left['source_id']]
            assert parse_events(await client.post('/api/chat', json=ordinary))[-1]['type'] == 'done'
            ordinary_turn = (await client.get(history_path(ordinary))).json()['messages'][0]['turn']
            assert 'template' not in ordinary_turn
    asyncio.run(run())


def test_invalid_or_stale_bindings_never_claim_or_dispatch(workbench, capsys, monkeypatch):
    def forbidden(*args, **kwargs):
        raise AssertionError('Unexpected template claim or execution')

    async def run():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            data = await source(client, 'pressure.txt', 'Normal pressure is 8 bar.')
            ref = reference(data)
            other = reference(await source(client, 'other.txt', 'Normal pressure is 9 bar.'))
            turn = await new_turn(client)
            valid = await prepare(client, turn, {'template_id': ANALYZE, 'version': 1,
                                                'sources': [ref], 'question': 'What is the operating pressure?'})
            new = await new_turn(client)
            state = workbench.state
            monkeypatch.setattr(state.engine._memory, 'claim_local_turn', forbidden)
            monkeypatch.setattr(state.local_chat_runs, 'start', forbidden)
            for field, value in [('session_id', new['session_id']), ('turn_id', new['turn_id']),
                                 ('model', 'ollama/other'), ('attempt', 2), ('message', 'Create a draft'),
                                 ('tool', 'shell')]:
                response = await client.post('/api/chat', json={**valid, field: value})
                assert response.status_code in (403, 409, 422), response.text
            for field, value in [('question', 'Different question'), ('version', 2), ('sources', [other]),
                ('sources', [{**ref, 'revision': ref['revision'] + 1}]), ('sources', [{**ref, 'digest': 'f' * 64}]),
                ('equipment', 'P-101'), ('template_id', COMPARE), ('tool', 'shell')]:
                changed = deepcopy(valid)
                changed['workflow_template']['configuration'][field] = value
                assert (await client.post('/api/chat', json=changed)).status_code in (404, 409, 422)
            for field, value in [('preview', 'f' * 64), ('preview', None), ('confirmed', False), ('expires_at', 1)]:
                changed = deepcopy(valid)
                changed['workflow_template'][field] = value
                assert (await client.post('/api/chat', json=changed)).status_code in (403, 409, 422)
            compare = await prepare(client, new, {'template_id': COMPARE, 'version': 1,
                'sources': [ref, other], 'attribute': 'pressure'})
            altered = deepcopy(compare)
            altered['workflow_template']['configuration']['attribute'] = 'torque'
            assert (await client.post('/api/chat', json=altered)).status_code == 409
            with monkeypatch.context() as override:
                override.setattr(local_chat.health, 'local_chat_model_digest', lambda *_: 'b' * 64)
                assert (await client.post('/api/chat', json=valid)).status_code == 409
            with monkeypatch.context() as override:
                override.setattr(state.engine._tool_registry, 'allows_local_tool', lambda *_: False)
                assert (await client.post('/api/chat', json=compare)).status_code == 503
            with monkeypatch.context() as override:
                original = state.engine._memory.stream_identity
                override.setattr(state.engine._memory, 'stream_identity', lambda sid: ('foreign-owner', original(sid)[1]))
                assert (await client.post('/api/chat', json=valid)).status_code == 404
            with monkeypatch.context() as override:
                override.setattr(workflow_templates, 'CATALOG', (workflow_templates.CATALOG[1],))
                assert (await client.post('/api/chat', json=valid)).status_code == 404
            updated = await upload(client, 'pressure.txt', b'Normal pressure is 10 bar.', previous=data)
            assert updated.status_code == 200
            assert (await client.post('/api/chat', json=valid)).status_code == 409
            before_withdrawal = await prepare(client, new, {'template_id': COMPARE, 'version': 1,
                'sources': [reference(updated.json()), other], 'attribute': 'pressure'})
            assert (await remove(client, other)).status_code == 200
            assert (await client.post('/api/chat', json=before_withdrawal)).status_code == 409
            assert (await client.get(history_path(turn))).json()['messages'] == []
    asyncio.run(run())


def test_concurrent_confirmation_cannot_start_second_execution(workbench, capsys, monkeypatch):
    async def run():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            ref = reference(await source(client, 'pressure.txt', 'P-101 normal pressure is 8 bar.'))
            turn = await new_turn(client)
            config = {'template_id': ANALYZE, 'version': 1, 'sources': [ref], 'question': 'What is the P-101 normal pressure?'}
            valid = await prepare(client, turn, config)
            conflict = await prepare(client, turn, {**config, 'equipment': 'Different optional context'})
            fixture_selection(workbench, monkeypatch)
            provider = workbench.state.model_router.get_provider('ollama')
            original = provider.chat
            started, release = asyncio.Event(), asyncio.Event()
            calls = []

            async def blocked(request):
                calls.append(request)
                started.set()
                await release.wait()
                return await original(request)

            monkeypatch.setattr(provider, 'chat', blocked)
            active = asyncio.create_task(client.post('/api/chat', json=valid))
            try:
                await asyncio.wait_for(started.wait(), 5)
                assert (await client.post('/api/chat', json=valid)).status_code == 409
                assert (await client.post('/api/chat', json=conflict)).status_code == 409
            finally:
                release.set()
                result = await active
            assert parse_events(result)[-1]['type'] == 'done'
            assert len(calls) == 1
            with monkeypatch.context() as override:
                override.setattr(workflow_templates, 'CATALOG', ())
                detail = await client.get(history_path(turn) + '/workflows/' + turn['turn_id'])
                assert detail.status_code == 200
                assert detail.json()['template'] == {'id': ANALYZE, 'version': 1}
    asyncio.run(run())


def test_cancelled_template_has_no_retry_or_second_dispatch(workbench, capsys, monkeypatch):
    async def run():
        async with workbench.router.lifespan_context(workbench), api_client(workbench) as client:
            await login(client, capsys)
            ref = reference(await source(client, 'pressure.txt', 'P-101 normal pressure is 8 bar.'))
            turn = await new_turn(client)
            config = {'template_id': ANALYZE, 'version': 1, 'sources': [ref], 'question': 'What is the P-101 normal pressure?'}
            valid = await prepare(client, turn, config)
            started = asyncio.Event()
            calls = []

            async def blocked(request):
                calls.append(request)
                started.set()
                await asyncio.Event().wait()

            monkeypatch.setattr(workbench.state.model_router.get_provider('ollama'), 'chat', blocked)
            active = asyncio.create_task(client.post('/api/chat', json=valid))
            try:
                await asyncio.wait_for(started.wait(), 5)
                cancellation = await client.post(cancel_path(turn))
                assert cancellation.status_code == 200, cancellation.text
            finally:
                if not started.is_set():
                    active.cancel()
                await active
            replay = await client.post('/api/chat', json=valid)
            assert replay.status_code == 200 and parse_events(replay)[-1]['error_code'] == 'TURN_CANCELLED'
            assert (await client.post('/api/chat', json={**valid, 'attempt': 2})).status_code == 403
            detail = await client.get(history_path(turn) + '/workflows/' + turn['turn_id'])
            assert detail.json()['can_retry'] is False and len(calls) == 1
    asyncio.run(run())
