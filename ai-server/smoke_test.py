#!/usr/bin/env python3
"""Verify a live OMNI self-hosted inference gateway end to end."""
import json
import os
import sys
import urllib.error
import urllib.request

base = os.environ.get("OMNI_GATEWAY_URL", "").rstrip("/")
token = os.environ.get("OMNI_MODEL_TOKEN", "")
if not base or not token:
    print("Set OMNI_GATEWAY_URL and OMNI_MODEL_TOKEN; do not pass secrets as command-line arguments.", file=sys.stderr)
    raise SystemExit(2)

def request(path, payload=None, auth=True):
    body = None if payload is None else json.dumps(payload).encode()
    headers = {"Accept": "application/json"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    if auth:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(base + path, data=body, headers=headers, method="GET" if body is None else "POST")
    try:
        with urllib.request.urlopen(req, timeout=190) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        try:
            detail = json.loads(raw)
        except (ValueError, UnicodeDecodeError):
            detail = {}
        return exc.code, detail

status, health = request("/health", auth=False)
if status != 200 or health.get("status") != "ready":
    print("FAIL: gateway/model health check did not report ready.", file=sys.stderr)
    raise SystemExit(1)
print("PASS: gateway and model report ready.")

status, _ = request("/v1/chat/completions", {"messages":[{"role":"user","content":"Reply with exactly: OMNI_OK"}]}, auth=False)
if status != 401:
    print("FAIL: unauthenticated requests must return HTTP 401.", file=sys.stderr)
    raise SystemExit(1)
print("PASS: gateway rejects requests without its bearer token.")

status, result = request("/v1/chat/completions", {
    "model":"omni-core",
    "messages":[
        {"role":"system","content":"Follow the user's instruction exactly."},
        {"role":"user","content":"Reply with exactly: OMNI_OK"}
    ],
    "max_tokens":32,
    "temperature":0,
    "stream":False
})
if status != 200:
    print("FAIL: authenticated generation returned HTTP " + str(status) + ".", file=sys.stderr)
    raise SystemExit(1)
try:
    text = result["choices"][0]["message"]["content"]
except (KeyError, IndexError, TypeError):
    print("FAIL: model response did not contain a chat completion.", file=sys.stderr)
    raise SystemExit(1)
if not isinstance(text, str) or not text.strip():
    print("FAIL: model returned empty content.", file=sys.stderr)
    raise SystemExit(1)
print("PASS: authenticated live inference returned non-empty model output.")
