#!/usr/bin/env python3
"""Run a real authenticated OMNI Wan video-generation smoke test."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

BASE_URL = os.environ.get("OMNI_VIDEO_URL", "http://127.0.0.1:8090").rstrip("/")
TOKEN = os.environ.get("OMNI_VIDEO_TOKEN", "")
PROMPT = os.environ.get(
    "OMNI_VIDEO_PROMPT",
    "A cinematic aerial view of a quiet tropical island at sunrise, gentle ocean waves, slow camera movement, natural golden light."
)
TIMEOUT_SECONDS = int(os.environ.get("OMNI_VIDEO_TIMEOUT_SECONDS", "1800"))


def request_json(path: str, method: str = "GET", payload: dict | None = None,
                 idempotency_key: str | None = None) -> dict:
    headers = {"Authorization": f"Bearer {TOKEN}", "X-OMNI-User-ID": "omni-gpu-smoke-test"}
    body = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(payload).encode("utf-8")
    if idempotency_key:
        headers["Idempotency-Key"] = idempotency_key
    req = urllib.request.Request(BASE_URL + path, data=body, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=60) as response:
        return json.loads(response.read())


def main() -> int:
    if not TOKEN:
        print("ERROR: set OMNI_VIDEO_TOKEN; the secret is never printed.", file=sys.stderr)
        return 2
    if not shutil.which("ffprobe"):
        print("ERROR: ffprobe is required on the machine running this test.", file=sys.stderr)
        return 2
    try:
        health_req = urllib.request.Request(BASE_URL + "/health")
        with urllib.request.urlopen(health_req, timeout=15) as response:
            health = json.loads(response.read())
        if health.get("status") != "ready":
            raise RuntimeError("Video service health endpoint did not report ready.")
        print("GPU video service ready:", health.get("gpu", "GPU detected"))

        job = request_json(
            "/v1/videos",
            method="POST",
            payload={"prompt": PROMPT},
            idempotency_key="omni-gpu-smoke:" + uuid.uuid4().hex,
        )
        job_id = job.get("id")
        if not isinstance(job_id, str) or not job_id:
            raise RuntimeError("Video service did not return a job ID.")
        print("Generation job accepted:", job_id)

        deadline = time.monotonic() + TIMEOUT_SECONDS
        last_progress = None
        while time.monotonic() < deadline:
            status = request_json("/v1/videos/" + job_id)
            state = status.get("status")
            progress = status.get("progress")
            if progress != last_progress:
                print(f"Generation status: {state} ({progress}%)")
                last_progress = progress
            if state == "succeeded":
                break
            if state == "failed":
                raise RuntimeError("Video generation failed: " + str(status.get("error_code", "unknown")))
            time.sleep(5)
        else:
            raise TimeoutError("Video generation did not finish before the configured timeout.")

        req = urllib.request.Request(
            BASE_URL + "/v1/videos/" + job_id + "/content",
            headers={"Authorization": f"Bearer {TOKEN}", "X-OMNI-User-ID": "omni-gpu-smoke-test"},
        )
        output = Path("omni-gpu-smoke-" + job_id + ".mp4")
        digest = hashlib.sha256()
        size = 0
        with urllib.request.urlopen(req, timeout=120) as response, output.open("wb") as target:
            while chunk := response.read(1024 * 1024):
                target.write(chunk)
                digest.update(chunk)
                size += len(chunk)
        if size < 1024:
            raise RuntimeError("Downloaded MP4 is unexpectedly small.")

        probe = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration",
             "-show_entries", "stream=codec_type", "-of", "json", str(output)],
            check=True, capture_output=True, text=True,
        )
        metadata = json.loads(probe.stdout)
        streams = metadata.get("streams", [])
        duration = float(metadata.get("format", {}).get("duration", 0))
        if not any(stream.get("codec_type") == "video" for stream in streams) or duration <= 1:
            raise RuntimeError("Downloaded MP4 failed FFprobe video-stream or duration validation.")

        print("REAL GPU GENERATION PASSED")
        print("Output:", output.resolve())
        print("Size:", size, "bytes")
        print("Duration:", round(duration, 2), "seconds")
        print("SHA-256:", digest.hexdigest())
        return 0
    except (urllib.error.URLError, urllib.error.HTTPError, RuntimeError, TimeoutError,
            subprocess.CalledProcessError, ValueError) as exc:
        print("GPU smoke test failed:", str(exc), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
