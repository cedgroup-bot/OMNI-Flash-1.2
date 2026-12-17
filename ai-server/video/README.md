# OMNI Video Engine

This is the first real, self-hosted text-to-video worker. It runs locally on an OMNI-controlled NVIDIA GPU host and does not call a hosted inference provider.

## Model and limits

- Model: `Wan-AI/Wan2.1-T2V-1.3B-Diffusers` (Apache-2.0).
- Initial output: 832×480 landscape, 81 frames, 16 FPS (about five seconds).
- One generation worker per service process; requests are queued in SQLite.
- Text-to-video only in this first engine. Image-to-video, audio, editing, and multi-GPU scheduling are not implemented yet.
- The service loads the model during startup and does not become healthy until CUDA and model weights initialize successfully. `/health` reports the selected GPU, VRAM, and inference dtype without exposing credentials.
- `OMNI_VIDEO_DTYPE=auto` selects bfloat16 when the GPU reports support, otherwise float16. Set it to `bf16` or `fp16` to force a mode; an unsupported forced bfloat16 setting fails startup clearly.

Wan's 1.3B checkpoint is the smaller starting point. Published model material describes roughly 8.19 GB VRAM in favorable configurations, while Diffusers documentation examples may require around 11 GB or more depending on versions and settings. Plan for at least 16 GB VRAM and benchmark on the actual GPU before production use. The first run downloads model weights into the persistent `wan-model-cache` volume.

References:
- [Wan 2.1 model card](https://huggingface.co/Wan-AI/Wan2.1-T2V-1.3B)
- [Diffusers Wan pipeline documentation](https://huggingface.co/docs/diffusers/v0.33.1/en/api/pipelines/wan)

## Run on a GPU host

1. Install Docker Compose, the NVIDIA driver, and NVIDIA Container Toolkit.
2. Create `ai-server/.env` with a long random `OMNI_VIDEO_TOKEN`. Keep it private; do not commit it.
3. Start the video worker from `ai-server/`:

   ```sh
   docker compose --profile video up -d --build video
   docker compose --profile video logs -f video
   ```

4. Wait for the container health check to report healthy. The first start downloads model weights and can take a long time.
5. The API is bound to host loopback only at `127.0.0.1:8090`. It is not directly exposed to the public internet.
6. Persist both `video-data` and `wan-model-cache`; losing `video-data` loses queued job metadata and generated files.

## Connect a private Cloudflare Tunnel

The Cloudflare Worker requires a stable HTTPS origin for `OMNI_VIDEO_URL`. Route a named Cloudflare Tunnel hostname to the loopback-only service:

- Public hostname: for example `video-origin.example.com`
- Tunnel service/origin: `http://localhost:8090`
- Cloudflare Worker secret `OMNI_VIDEO_URL`: `https://video-origin.example.com`
- Cloudflare Worker secret `OMNI_VIDEO_TOKEN`: the exact same secret as `OMNI_VIDEO_TOKEN` in `ai-server/.env`

Configure the tunnel on the GPU host (or a trusted tunnel connector that can reach the host's loopback port). Do not publish port 8090 on a public interface, do not disable the bearer-token check, and do not place the token in frontend code or Git. The tunnel hostname should be dedicated to this origin and protected by HTTPS.

After setting both Worker secrets, deploy the Worker. The website calls only the same-origin `/api/videos` routes; the Worker forwards authenticated requests to this private video origin.

## Verify the private service before connecting the website

From the GPU host:

```sh
curl -fsS http://127.0.0.1:8090/health
```

The response must report `"status":"ready"`. Then send one real generation request from a trusted machine that can reach the tunnel:

```sh
curl -X POST https://video-origin.example.com/v1/videos \
  -H "Authorization: Bearer $OMNI_VIDEO_TOKEN" \
  -H "X-OMNI-User-ID: smoke-test-owner" \
  -H "Content-Type: application/json" \
  -d '{"prompt":"A cinematic aerial view of a tropical island at sunrise, gentle waves and moving clouds","seed":42}'
```

Poll the returned `status_url` with the same authorization and owner headers. Download the `content_url` only after the job status becomes `succeeded`. Confirm the downloaded file is a playable MP4 before treating generation as operational.

## Operational constraints

- SQLite provides durable single-host queue metadata, not multi-host scheduling. Run exactly one service replica against this database. The queue is capped at 20 waiting jobs by default; tune `OMNI_VIDEO_MAX_QUEUED_JOBS` only after sizing disk and GPU capacity.
- A process restart requeues jobs marked running. A job may therefore be regenerated after a crash; exactly-once GPU execution is not guaranteed.
- Generated MP4 files and model weights are stored on persistent local volumes. Terminal job records and MP4 files are automatically cleaned after seven days by default; tune `OMNI_VIDEO_JOB_RETENTION_SECONDS` to change retention. Cleanup deletes an MP4 before its job row and retains the row if file deletion fails, so operators can retry instead of silently losing the record. R2/S3 object storage is not integrated yet.
- The API token is a private service credential. Never expose the video port publicly or put the token in browser code. The API accepts an optional `Idempotency-Key`; keys are scoped to the owner and return the existing job for identical prompt/seed retries, preventing duplicate GPU submissions after a Worker retry. Reusing a key with a different prompt or explicit seed returns HTTP 409.
- The existing Qwen LLM and Wan video model are separate GPU workloads. Do not schedule them concurrently on one GPU unless measured VRAM headroom supports both; a separate GPU host is recommended. The video Compose service is opt-in for this reason.
- The Worker-to-video proxy and browser workflow integration are present in the feature branch, but the service has not yet been run against a provisioned GPU. A successful CI build or unit test does not prove real video generation. Verify on the target GPU before advertising the feature as live.
