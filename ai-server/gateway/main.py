import hmac
import json
import os
from typing import Any

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse

TOKEN = os.environ.get("OMNI_MODEL_TOKEN", "")
MODEL_URL = os.environ.get("MODEL_URL", "http://model:8000").rstrip("/")
MODEL_NAME = os.environ.get("MODEL_NAME", "omni-core")
MAX_REQUEST_BYTES = int(os.environ.get("MAX_REQUEST_BYTES", "65536"))
MAX_MESSAGES = 40
MAX_MESSAGE_CHARS = 12000

app = FastAPI(title="OMNI Core Gateway", docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/health")
async def health() -> JSONResponse:
    if not TOKEN:
        return JSONResponse({"status": "not_configured", "service": "omni-core-gateway"}, status_code=503)
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(3.0, connect=1.0)) as client:
            response = await client.get(f"{MODEL_URL}/health")
        if response.status_code >= 400:
            raise HTTPException(status_code=503, detail="Model server is not ready.")
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=503, detail="Model server is not reachable.") from exc
    return JSONResponse({"status": "ready", "service": "omni-core-gateway", "model": MODEL_NAME})


@app.post("/v1/chat/completions")
async def chat(request: Request) -> JSONResponse:
    if not TOKEN:
        raise HTTPException(status_code=503, detail="OMNI model gateway is not configured.")
    supplied = request.headers.get("authorization", "")
    if not hmac.compare_digest(supplied, f"Bearer {TOKEN}"):
        raise HTTPException(status_code=401, detail="Unauthorized.")

    length = request.headers.get("content-length")
    if length is not None:
        if not length.isdigit():
            raise HTTPException(status_code=400, detail="Invalid Content-Length header.")
        if int(length) > MAX_REQUEST_BYTES:
            raise HTTPException(status_code=413, detail="Request is too large.")

    raw = bytearray()
    async for chunk in request.stream():
        raw.extend(chunk)
        if len(raw) > MAX_REQUEST_BYTES:
            raise HTTPException(status_code=413, detail="Request is too large.")
    try:
        payload: dict[str, Any] = json.loads(raw)
    except (json.JSONDecodeError, UnicodeDecodeError, TypeError) as exc:
        raise HTTPException(status_code=400, detail="Invalid JSON body.") from exc
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="JSON body must be an object.")

    messages = payload.get("messages")
    if not isinstance(messages, list) or not messages or len(messages) > MAX_MESSAGES:
        raise HTTPException(status_code=400, detail="Provide between 1 and 40 chat messages.")
    clean_messages = []
    for message in messages:
        if not isinstance(message, dict) or message.get("role") not in {"system", "user", "assistant"}:
            raise HTTPException(status_code=400, detail="Invalid message role.")
        content = message.get("content")
        if not isinstance(content, str) or not content.strip() or len(content) > MAX_MESSAGE_CHARS:
            raise HTTPException(status_code=400, detail="Each message must contain 1–12,000 characters.")
        clean_messages.append({"role": message["role"], "content": content})

    try:
        raw_max_tokens = payload.get("max_tokens", 900)
        raw_temperature = payload.get("temperature", 0.7)
        if isinstance(raw_max_tokens, bool) or isinstance(raw_temperature, bool):
            raise ValueError("Boolean generation setting.")
        max_tokens = max(32, min(int(raw_max_tokens), 1200))
        temperature = float(raw_temperature)
        if not 0.0 <= temperature <= 1.2:
            raise ValueError("Temperature out of range.")
    except (TypeError, ValueError, OverflowError) as exc:
        raise HTTPException(status_code=400, detail="Invalid generation settings.") from exc

    body = {
        "model": MODEL_NAME,
        "messages": clean_messages,
        "max_tokens": max_tokens,
        "temperature": temperature,
        "stream": False,
    }
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(180.0, connect=10.0)) as client:
            upstream = await client.post(
                f"{MODEL_URL}/v1/chat/completions",
                json=body,
                headers={"Authorization": f"Bearer {TOKEN}"},
            )
    except httpx.TimeoutException as exc:
        raise HTTPException(status_code=504, detail="OMNI model generation timed out. Try a shorter prompt.") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="OMNI model server could not be reached.") from exc

    if upstream.status_code >= 500:
        raise HTTPException(status_code=502, detail="OMNI model server returned an error.")
    if upstream.status_code >= 400:
        raise HTTPException(status_code=502, detail="OMNI model rejected the request.")
    try:
        result = upstream.json()
    except ValueError as exc:
        raise HTTPException(status_code=502, detail="OMNI model returned an invalid response.") from exc
    if not isinstance(result, dict):
        raise HTTPException(status_code=502, detail="OMNI model returned an invalid response.")
    return JSONResponse(result, headers={"Cache-Control": "no-store"})
