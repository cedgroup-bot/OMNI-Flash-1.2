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
- `ffmpeg` / `ffprobe` on the host for the downloadable MP4 smoke-test validation (for Ubuntu: `sudo apt-get install -y ffmpeg`).
- A public HTTPS hostname proxied through Cloudflare for the gateway and video origin routes.
- A long random shared secret. Do not commit it.

## Start the model and video engine

On the NVIDIA GPU host, copy the environment template and generate two different secrets:

```sh
cp .env.example .env
openssl rand -hex 32
openssl rand -hex 32
```

Put the first random value in `OMNI_MODEL_TOKEN` and the second in `OMNI_VIDEO_TOKEN` inside `.env`. Do not reuse the same value. Keep `.env` private and never commit it.

Start both self-hosted services:

```sh
docker compose --profile video up -d --build
docker compose logs -f model video
```

The first startup downloads Qwen and Wan model weights and can take a long time. The model gateway binds only to `127.0.0.1:8080`; the video API binds only to `127.0.0.1:8090`. Do not expose either port directly to the public internet. The video container uses CPU offload to reduce its GPU memory requirement, but simultaneous Qwen and Wan inference still requires adequate GPU memory. For reliable concurrent workloads, use separate GPUs or separate GPU hosts; do not assume a single small GPU can run both models without memory pressure.

Use Cloudflare Tunnel (or another authenticated HTTPS reverse proxy) with two private origin routes:
- `ai-origin.example.com` → `http://localhost:8080`
- `video-origin.example.com` → `http://localhost:8090`

Do not publish the vLLM port `8000` or make the video service public without the Worker authentication layer.

## Connect the Cloudflare Worker

Set these Worker settings (never put secrets in frontend code or Git):

- `OMNI_INFERENCE_URL`: the HTTPS gateway origin, e.g. `https://ai-origin.example.com`
- `OMNI_INFERENCE_TOKEN`: the exact same random value as `OMNI_MODEL_TOKEN`
- `OMNI_VIDEO_URL`: the HTTPS video origin, e.g. `https://video-origin.example.com`
- `OMNI_VIDEO_TOKEN`: the exact same random value as `OMNI_VIDEO_TOKEN` in the GPU host's `.env`

Use Worker secrets for both tokens (for example, `npx wrangler secret put OMNI_INFERENCE_TOKEN` and `npx wrangler secret put OMNI_VIDEO_TOKEN`). Set the two HTTPS origin URLs as Worker variables. Then deploy the Worker. The browser calls only same-origin OMNI routes; the Worker authenticates to both private GPU services. No user needs a Puter login or a third-party AI account.

## Verify

```sh
curl -fsS https://ai-origin.example.com/health
```

Then open `https://YOUR-OMNI-WEBSITE/ai.html` and send a prompt. The AI status indicator changes to “Model configured” when the Worker has its two server-side settings. A real reply confirms the full inference path.

## Verify real GPU video generation

After the video service reports ready, run the real generation test from the GPU host. It submits an authenticated Wan job, polls until completion, downloads the MP4, validates the video stream and duration with FFprobe, and prints the SHA-256 digest. The token is never printed.

```sh
export OMNI_VIDEO_URL="http://127.0.0.1:8090"
read -rsp "Video token: " OMNI_VIDEO_TOKEN; echo
export OMNI_VIDEO_TOKEN
python3 smoke_test_video.py
unset OMNI_VIDEO_TOKEN
```

The test creates an `omni-gpu-smoke-*.mp4` file in the current directory. A passing CI test cannot replace this real GPU-host test; it must be run on the actual NVIDIA deployment.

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

The default retention period is 30 days (`OMNI_VIDEO_JOB_RETENTION_SECONDS=2592000`). Expired files are removed by the service cleanup task. Set a larger value to retain media longer; the local volume is persistent but is not itself a backup. When the R2 binding is active, assembled MP4s are also stored off-host and can be downloaded after the GPU host's local copy expires. Until R2 is enabled and the Studio reports `Durable R2 archive verified`, back up the `video-data` volume, including the SQLite database and its WAL files, together with the media directory.

Every assembled MP4 is probed after FFmpeg finishes and receives a SHA-256 digest in its metadata. A successful assembly means the MP4 passed stream and duration validation. An off-host copy exists only when the response reports `archive_status: archived`.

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
