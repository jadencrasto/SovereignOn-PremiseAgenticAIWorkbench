"""Provider deadlines and owned local attempts using in-process Ollama responses."""

import asyncio
import json
from contextlib import aclosing

import httpx
import pytest
from pydantic import ValidationError

from backend.config import Settings
from backend.local_dev import runtime_settings
from backend.models.base import ChatRequest, Message
from backend.models.ollama_provider import MODEL_TIMEOUT_MESSAGE, OllamaProvider
from backend.models.router import ModelRouter
from test_l1_local_dev import local_settings
from test_l2_local_turns import (
    MODEL, api_client, cancel_path, history_path, login, new_turn, parse_events, workbench,
)


def output(content, *, done=False, reason='stop'):
    return (json.dumps({'model': MODEL, 'done': done, 'done_reason': reason,
                        'message': {'role': 'assistant', 'content': content}}) + '\n').encode()


class Reply(httpx.AsyncByteStream):
    def __init__(self, chunks):
        self.chunks = chunks
        self.closed = False

    def __aiter__(self):
        return self.chunks()

    async def aclose(self):
        self.closed = True


async def use_reply(provider, reply):
    await provider._client.aclose()
    provider._client = httpx.AsyncClient(
        base_url=provider._base_url, trust_env=False,
        transport=httpx.MockTransport(lambda _: httpx.Response(200, stream=reply)),
    )


@pytest.mark.asyncio
@pytest.mark.parametrize('timeline,expected', [
    ([(50, 'A'), (100, ' B'), (150, ' C'), (230, ' D'), (280, '')], 'A B C D'),
    ([(50, 'A'), (100, ' B'), (150, ' C'), (230, ' D'), (301, '')], None),
    ([(10, 'A'), (85, None), (105, ''), (131, '')], None),
], ids=['progress-beyond-120', 'total-cap-despite-progress', 'blank-and-empty-frames-do-not-reset-idle'])
async def test_stream_deadlines_follow_valid_output_not_total_elapsed_alone(monkeypatch, timeline, expected):
    loop = asyncio.get_running_loop()
    start = now = loop.time()

    async def chunks():
        nonlocal now
        for index, (elapsed, token) in enumerate(timeline):
            now = start + elapsed
            yield b'\n' if token is None else output(token, done=index == len(timeline) - 1)

    reply = Reply(chunks)
    provider = OllamaProvider('http://127.0.0.1:11434')
    try:
        await use_reply(provider, reply)
        request = ChatRequest(messages=[Message('user', 'Hello')], model=MODEL)
        with monkeypatch.context() as patch:
            patch.setattr(loop, 'time', lambda: now)
            async with aclosing(provider.chat_stream(request)) as stream:
                if expected is None:
                    with pytest.raises(RuntimeError, match=MODEL_TIMEOUT_MESSAGE):
                        async for _ in stream:
                            pass
                else:
                    packets = [packet async for packet in stream]
                    assert ''.join(packet.delta for packet in packets) == expected
                    assert packets[-1].done
        assert reply.closed
    finally:
        await provider.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize('local', [False, True])
async def test_ollama_router_propagates_all_three_timeouts(tmp_path, local):
    options = dict(model_timeout_seconds=71, model_stream_idle_timeout_seconds=47,
                   model_stream_max_duration_seconds=211)
    if local:
        cfg = runtime_settings(local_settings(**options), tmp_path)
    else:
        cfg = Settings(_env_file=None, SOVEREIGNAI_RUN_PROFILE=None, **options)
    router = ModelRouter(cfg)
    try:
        provider = router.get_provider('ollama')
        assert provider._timeout == 71
        assert provider._stream_idle_timeout == 47
        assert provider._stream_max_duration == 211
    finally:
        await router.aclose()


@pytest.mark.parametrize('field', ['model_stream_idle_timeout_seconds', 'model_stream_max_duration_seconds'])
@pytest.mark.parametrize('value', [0, 301])
def test_stream_timeout_settings_are_bounded(field, value):
    with pytest.raises(ValidationError, match=field):
        local_settings(**{field: value})


@pytest.mark.asyncio
@pytest.mark.parametrize('ending,error_code', [
    ('idle', 'MODEL_TIMEOUT'),
    ('http_timeout', 'MODEL_TIMEOUT'),
    ('malformed', 'MODEL_INCOMPLETE'),
    ('truncated', 'MODEL_INCOMPLETE'),
    ('eof', 'MODEL_INCOMPLETE'),
    ('complete', None),
])
async def test_local_provider_endings_close_and_never_commit_partial_answers(workbench, capsys, ending, error_code):
    async def chunks():
        yield output('A partial response.')
        if ending == 'idle':
            await asyncio.Event().wait()
        elif ending == 'http_timeout':
            raise httpx.ReadTimeout('synthetic socket inactivity')
        elif ending == 'malformed':
            yield b'not JSON\n'
        elif ending == 'truncated':
            yield output(' Truncated.', done=True, reason='length')
        elif ending == 'complete':
            yield output(' Complete.', done=True)

    reply = Reply(chunks)
    async with workbench.router.lifespan_context(workbench), api_client(workbench) as browser:
        await login(browser, capsys)
        provider = workbench.state.model_router.get_provider('ollama')
        provider._stream_idle_timeout = .05
        await use_reply(provider, reply)
        turn = await new_turn(browser)
        events = parse_events(await browser.post('/api/chat', json=turn))
        history = (await browser.get(history_path(turn))).json()['messages']
        assert reply.closed and not workbench.state.local_chat_runs.active
        if error_code:
            assert events[-1]['error_code'] == error_code
            assert not any(event['type'] == 'done' for event in events)
            assert len(history) == 1 and history[0]['turn']['state'] == 'failed'
        else:
            assert events[-1]['type'] == 'done'
            assert history[-1]['content'] == 'A partial response. Complete.'


@pytest.mark.asyncio
@pytest.mark.parametrize('mode', ['stop', 'stream_disconnect', 'nonstream_disconnect'])
async def test_stop_and_client_disconnect_close_the_http_response(workbench, capsys, mode):
    waiting = asyncio.Event()

    async def stalled():
        yield output('An uncommitted response.')
        waiting.set()
        await asyncio.Event().wait()

    reply = Reply(stalled)
    async with workbench.router.lifespan_context(workbench), api_client(workbench) as browser:
        await login(browser, capsys)
        await use_reply(workbench.state.model_router.get_provider('ollama'), reply)
        turn = await new_turn(browser)
        if mode == 'stop':
            pending = asyncio.create_task(browser.post('/api/chat', json=turn))
            try:
                await asyncio.wait_for(waiting.wait(), 2)
                assert (await browser.post(cancel_path(turn))).json()['state'] == 'cancelled'
                assert parse_events(await asyncio.wait_for(pending, 2))[-1]['error_code'] == 'TURN_CANCELLED'
            finally:
                if not pending.done():
                    pending.cancel()
                    await asyncio.gather(pending, return_exceptions=True)
        else:
            payload = {**turn, 'stream': mode == 'stream_disconnect'}
            request = browser.build_request('POST', '/api/chat', json=payload)
            scope = {'type': 'http', 'asgi': {'version': '3.0', 'spec_version': '2.4'},
                     'http_version': '1.1', 'method': 'POST', 'scheme': 'http',
                     'path': '/api/chat', 'raw_path': b'/api/chat', 'query_string': b'',
                     'root_path': '', 'headers': [(name.lower(), value) for name, value in request.headers.raw],
                     'client': ('127.0.0.1', 1), 'server': ('127.0.0.1', 8000)}
            received = False

            async def receive():
                nonlocal received
                if not received:
                    received = True
                    return {'type': 'http.request', 'body': request.content, 'more_body': False}
                await waiting.wait()
                return {'type': 'http.disconnect'}

            async def send(_):
                pass

            await asyncio.wait_for(workbench(scope, receive, send), 2)
        history = (await browser.get(history_path(turn))).json()['messages']
        assert waiting.is_set() and reply.closed and not workbench.state.local_chat_runs.active
        assert len(history) == 1
        assert history[0]['turn']['state'] == ('cancelled' if mode == 'stop' else 'interrupted')
