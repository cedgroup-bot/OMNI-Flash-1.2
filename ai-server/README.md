# OMNI Core — self-hosted inference

This stack runs OMNI's own open-weight language model. It does **not** call Puter, Gemini, OpenRouter, or another hosted inference API. The model weights are downloaded from the public Hugging Face model repository on first startup; inference happens on the GPU server you control.

## Model and runtime

- Model: [Qwen/Qwen3-4B-Instruct-2507](https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507)
- License: Apache 2.0
- Runtime: vLLM OpenAI-compatible server
- Gateway: private FastAPI service that authenticates the Cloudflare Worker and only exposes the chat-completions route.
- Default context: 8,192 tokens to keep initial GPU memory requirements controlled.

Qwen3-4B-Instruct-2507 is a 4-billion-parameter instruction model. The initial deployment targets a CUDA/NVIDIA GPU host with adequate VRAM (plan for at least 12–16 GB VRAM for a practical first deployment; actual memory depends on model dtype, context, and concurrency). This is a modest starting model, not GPT-6-level capability.

## Requirements

- Linux x86-64 host with NVIDIA GPU and a compatible NVIDIA driver / NVIDIA Container Toolkit.
- Docker Engine and Docker Compose plugin.
- A public HTTPS hostname proxied through Cloudflare for the gateway.
- A long random shared secret. Do not commit it.

## Start the model

From this directory:

```sh
cp .env.example .env
# Edit .env and set OMNI_MODEL_TOKEN to a long random secret.
docker compose up -d --build
docker compose logs -f model
```

The first start downloads model weights and can take time. The vLLM model port is private to the Docker network. The gateway binds only to 127.0.0.1:8080 on the host; do not expose port 8000 publicly.

Put a Cloudflare Tunnel or an HTTPS reverse proxy in front of host port 8080. Point a hostname such as `ai-origin.example.com` to that private gateway. Keep the gateway token check enabled. Do not publish the model container port.

## Connect the Cloudflare Worker

Set these Worker secrets (never put them in frontend code or Git):

- `OMNI_INFERENCE_URL`: the HTTPS gateway origin, e.g. `https://ai-origin.example.com`
- `OMNI_INFERENCE_TOKEN`: the exact same random value as `OMNI_MODEL_TOKEN`

Then deploy the Worker. The browser calls only the same-origin `/api/ai/chat` route; the Worker authenticates to this self-hosted gateway. No user needs a Puter login or a third-party AI account.

## Verify

```sh
curl -fsS https://ai-origin.example.com/health
```

Then open `https://YOUR-OMNI-WEBSITE/ai.html` and send a prompt. The AI status indicator changes to “Model configured” when the Worker has its two server-side settings. A real reply confirms the full inference path.

## Security and operating notes

- The Worker uses a Cloudflare Rate Limiting binding set to 8 requests per minute per client IP per Cloudflare location. Cloudflare documents this as approximate and location-local; mobile users behind a shared carrier IP can share the allowance. It is an abuse-control guard, not a strict global quota.
- Keep the origin proxied through Cloudflare, require HTTPS, and do not expose the vLLM port.
- The Worker limits request size and model output length; the gateway independently validates the shared secret, message count, content size, and generation limits.
- Monitor GPU memory, request volume, and server logs. Scale GPU capacity before increasing concurrency.
- This deployment is not free to run: the model weights are open, but GPU hosting, electricity, storage, and bandwidth may cost money.

## Durable final-video archive (Cloudflare R2)

The Worker includes an optional private R2 archive adapter for assembled MP4s. When the `MEDIA_ARCHIVE` R2 binding is enabled, the Worker streams each completed MP4 from the authenticated private video service into a deterministic owner-scoped object key, then records the object key, SHA-256 digest, and size in D1. Repeated assembly requests use the existing media idempotency key, so an archive retry does not require another video render. Final-video downloads check the owner's R2 archive before falling back to the GPU host's local volume.

To activate the archive, first enable R2 for the Cloudflare account and create a private bucket named `omni-media-archive`. Then add this binding to the root `wrangler.jsonc`:

```json
"r2_buckets": [
  {
    "binding": "MEDIA_ARCHIVE",
    "bucket_name": "omni-media-archive"
  }
]
```

Apply D1 migration `0002_media_archive.sql` before deploying the Worker. Do not enable public bucket access: downloads are authorized by Firebase identity or the private video capability and the D1 owner record. The R2 bucket is not yet active in this account; Cloudflare currently returns an R2-not-enabled response, so the code safely reports `not_configured` until the bucket binding exists. No R2 subscription or paid resource has been activated automatically.

## Media storage and retention

The video service stores job metadata in SQLite and generated clips, narration assets, and assembled MP4 files under the Docker named volume `video-data`. The named volume survives normal container recreation and image upgrades; do not run `docker compose down -v` unless you intentionally want to delete all stored media.

The default retention period is 30 days (`OMNI_VIDEO_JOB_RETENTION_SECONDS=2592000`). Expired files are removed by the service cleanup task. Set a larger value to retain media longer; this local-volume configuration is persistent but is not a backup or multi-region archive. For disaster recovery, stop writes and back up the `video-data` volume, including the SQLite database and its WAL files, together with the media directory. A future object-storage adapter can provide off-host archival and lifecycle policies.

Every assembled MP4 is probed after FFmpeg finishes and receives a SHA-256 digest in its metadata. A successful assembly means the MP4 passed stream and duration validation; it does not mean an off-host backup exists.

## Live deployment smoke test

After the GPU stack is running and the gateway is reachable over HTTPS, verify the actual model—not only the container health endpoint:

```sh
export OMNI_GATEWAY_URL="https://ai-origin.example.com"
read -rsp "Gateway token: " OMNI_MODEL_TOKEN; echo
export OMNI_MODEL_TOKEN
python3 smoke_test.py
unset OMNI_MODEL_TOKEN
```

The script checks gateway/model readiness, confirms that missing bearer credentials are rejected with HTTP 401, then sends a real prompt and verifies a non-empty completion. It never prints the secret or response content. Run it from a trusted machine; do not commit the token or place it in browser JavaScript.
