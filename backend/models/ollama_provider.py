"""
backend/models/ollama_provider.py
----------------------------------
Ollama provider adapter.

Implements BaseModelProvider by calling the Ollama HTTP API directly
via httpx (async).  No third-party Ollama SDK required.

API endpoints used:
  POST /api/chat          — chat completion (streaming & non-streaming)
  GET  /api/tags          — list locally available models
  GET  /                  — health check (root returns Ollama version string)

Phase 5: vision support
  When a Message carries non-empty .images, they are forwarded in Ollama's
  expected format: {"role": ..., "content": ..., "images": [<base64>, ...]}.
  Text-only messages are sent without an 'images' key — identical to Phase 4.
"""

from __future__ import annotations

import json
import asyncio
import logging
from contextlib import AsyncExitStack
from typing import AsyncIterator, List, Optional

import anyio
import httpx

from backend.health.capabilities import model_key
from backend.models.base import (
    BaseModelProvider,
    ChatChunk,
    ChatRequest,
    ChatResponse,
    Message,
)

logger = logging.getLogger(__name__)
MODEL_TIMEOUT_MESSAGE = "Model request timed out"


class OllamaProvider(BaseModelProvider):
    """Adapter for the locally-running Ollama inference server."""

    def __init__(self, base_url: str, timeout: float = 120.0, *,
                 stream_idle_timeout: float = 120.0, stream_max_duration: float = 300.0) -> None:
        """
        Args:
            base_url: Ollama server URL, e.g. 'http://localhost:11434'.
                      Read from settings — never hardcoded.
            timeout: HTTP timeout in seconds for non-streaming calls.
            stream_idle_timeout: Seconds without model output during a streaming read.
            stream_max_duration: Total wall-clock budget for one streaming request.
        """
        self._base_url = base_url.rstrip("/")
        self._timeout = timeout
        self._stream_idle_timeout = stream_idle_timeout
        self._stream_max_duration = stream_max_duration
        # High-performance client with persistent connection pooling & keep-alive
        self._client = httpx.AsyncClient(
            base_url=self._base_url,
            trust_env=False,
            limits=httpx.Limits(max_keepalive_connections=20, max_connections=50, keepalive_expiry=120.0),
            timeout=httpx.Timeout(connect=5.0, read=timeout, write=15.0, pool=5.0),
        )


    @property
    def provider_name(self) -> str:
        return "ollama"

    # ------------------------------------------------------------------
    # Public interface implementation
    # ------------------------------------------------------------------

    @staticmethod
    def _decode_response(data: object, expected_model: str) -> tuple[str, bool]:
        if not isinstance(data, dict) or not isinstance(data.get("done"), bool):
            raise RuntimeError("Invalid model response")
        returned_model = data.get("model")
        if not isinstance(returned_model, str) or not returned_model or model_key(returned_model) != model_key(expected_model):
            raise RuntimeError("Invalid model response")
        message = data.get("message")
        if (not isinstance(message, dict) or message.get("role") != "assistant"
                or not isinstance(message.get("content"), str)):
            raise RuntimeError("Invalid model response")
        if data.get("error") or message.get("tool_calls"):
            raise RuntimeError("Invalid model response")
        # A terminal marker with a truncation/error reason is not a completed
        # answer and must not be persisted or presented as one.
        if data["done"] and data.get("done_reason", "stop") != "stop":
            raise RuntimeError("Incomplete model response")
        return message["content"], data["done"]

    @staticmethod
    def _http_error(exc: Exception) -> RuntimeError:
        if isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code == 404:
            return RuntimeError("Selected model is unavailable")
        if isinstance(exc, (httpx.TimeoutException, TimeoutError)):
            return RuntimeError(MODEL_TIMEOUT_MESSAGE)
        return RuntimeError("Model provider unavailable")

    async def chat(self, request: ChatRequest) -> ChatResponse:
        try:
            async with asyncio.timeout(self._timeout):
                resp = await self._client.post("/api/chat", json=self._build_payload(request, stream=False))
                resp.raise_for_status()
                try:
                    content, done = self._decode_response(resp.json(), request.model)
                except (ValueError, TypeError) as exc:
                    raise RuntimeError("Invalid model response") from exc
                if not done or not content.strip():
                    raise RuntimeError("Incomplete model response")
                return ChatResponse(content=content, model=request.model, provider=self.provider_name)
        except (httpx.HTTPError, TimeoutError) as exc:
            raise self._http_error(exc) from exc

    async def chat_stream(self, request: ChatRequest) -> AsyncIterator[ChatChunk]:
        loop = asyncio.get_running_loop()
        started = loop.time()
        deadline = started + self._stream_max_duration
        idle_deadline = started + self._stream_idle_timeout
        http_timeout = httpx.Timeout(connect=5.0, read=self._stream_idle_timeout, write=15.0, pool=5.0)
        try:
            resources = AsyncExitStack()
            try:
                async with asyncio.timeout_at(min(deadline, idle_deadline)):
                    response = await resources.enter_async_context(
                        self._client.stream("POST", "/api/chat", json=self._build_payload(request, stream=True),
                                            timeout=http_timeout)
                    )
                response.raise_for_status()
                lines = response.aiter_lines()
                resources.push_async_callback(lines.aclose)
                while True:
                    # Keep timeout scopes inside provider reads so they cannot cancel the caller while it handles a chunk.
                    read_deadline = min(deadline, idle_deadline)
                    if loop.time() >= read_deadline:
                        raise TimeoutError
                    async with asyncio.timeout_at(read_deadline):
                        line = await anext(lines, None)
                    if loop.time() >= read_deadline:
                        raise TimeoutError
                    if line is None:
                        raise RuntimeError("Model response interrupted")
                    if not line.strip():
                        continue
                    try:
                        data = json.loads(line)
                    except (ValueError, TypeError) as exc:
                        raise RuntimeError("Invalid model response") from exc
                    delta, done = self._decode_response(data, request.model)
                    yield ChatChunk(delta=delta, done=done)
                    if done:
                        return
                    # A validated output delta resets idle time. Blank lines and empty frames do not.
                    # Consumer processing between reads is charged only to the total budget.
                    if delta:
                        idle_deadline = loop.time() + self._stream_idle_timeout
            finally:
                with anyio.CancelScope(shield=True):
                    await resources.aclose()
        except (httpx.HTTPError, TimeoutError) as exc:
            raise self._http_error(exc) from exc

    async def list_models(self) -> List[str]:
        """Return model tags available in the local Ollama instance."""
        try:
            resp = await self._client.get("/api/tags")
            resp.raise_for_status()
            data = resp.json()
            return [m["name"] for m in data.get("models", [])]
        except Exception as exc:
            logger.warning("Ollama list_models failed: %s", exc)
            return []

    async def health_check(self) -> bool:
        """Ping Ollama root endpoint.  Returns True if reachable."""
        try:
            resp = await self._client.get("/", timeout=5.0)
            return resp.status_code == 200
        except Exception:
            return False

    async def unload_model(self, model_name: str) -> bool:
        """
        Actively evict/unload a model from VRAM by calling Ollama /api/generate with keep_alive: 0.
        Essential for 4 GB VRAM GPUs so LLM and VLM are never co-resident.
        """
        clean_model = model_name.split("/")[-1]
        try:
            resp = await self._client.post(
                "/api/generate",
                json={"model": clean_model, "keep_alive": 0},
                timeout=10.0,
            )
            logger.info("Ollama unload_model | model=%s status=%d", clean_model, resp.status_code)
            return resp.status_code == 200
        except Exception as exc:
            logger.warning("Ollama unload_model failed for %s: %s", clean_model, exc)
            return False

    # ------------------------------------------------------------------
    # Helpers
    # ------------------------------------------------------------------

    @staticmethod
    def _build_payload(request: ChatRequest, stream: bool) -> dict:
        """
        Convert a generic ChatRequest to the Ollama /api/chat payload.

        Phase 5 vision support:
          - If a Message has non-empty .images, include 'images' key in
            that message dict (Ollama's multimodal format).
          - If ChatRequest.images is set, attach to the LAST
            user message in the list (the current user turn).
          - Enforces bounded context (num_ctx: 4096) to save ~800 MB VRAM on 4 GB GPUs.
        """
        messages = []
        for m in request.messages:
            msg_dict: dict = {"role": m.role, "content": m.content}
            if m.images:
                msg_dict["images"] = list(m.images)
            messages.append(msg_dict)

        if request.images:
            for msg_dict in reversed(messages):
                if msg_dict["role"] == "user":
                    existing = msg_dict.get("images", [])
                    msg_dict["images"] = existing + list(request.images)
                    break

        payload: dict = {
            "model": request.model,
            "messages": messages,
            "stream": stream,
            "keep_alive": "30m",  # Keep model resident in VRAM to eliminate cold-start lag
            "options": {
                "temperature": request.temperature,
                "num_ctx": 4096,   # Bounded KV cache footprint for 4 GB VRAM
                "num_thread": 8,   # Maximize multi-core execution on AMD Ryzen 7 6800HS
            },
        }
        if request.max_tokens is not None:
            payload["options"]["num_predict"] = request.max_tokens
        if request.response_schema is not None:
            payload["format"] = request.response_schema
        return payload


    async def aclose(self) -> None:
        """Clean up the underlying HTTP client."""
        await self._client.aclose()

