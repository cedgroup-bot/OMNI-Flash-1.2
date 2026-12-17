# OMNI Video Engine

This is the first real, self-hosted text-to-video worker. It runs locally on an OMNI-controlled NVIDIA GPU host and does not call a hosted inference provider.

## Model and limits

- Model: `Wan-AI/Wan2.1-T2V-1.3B-Diffusers` (Apache-2.0).
- Initial output: 832×480 landscape, 81 frames, 16 FPS (about five seconds).
- One generation worker per service process; requests are queued in SQLite.
- Text-to-video only in this first engine. Image-to-video, audio, editing, and multi-GPU scheduling are not implemented yet.
- The service loads the model during startup and does not become healthy until CUDA and model weights initialize successfully.

Wan's 1.3B checkpoint is the smaller starting point. Published model material describes roughly 8.19 GB VRAM in favorable configurations, while Diffusers documentation examples may require around 11 GB or more depending on versions and settings. Plan for at least 16 GB VRAM and benchmark on the actual GPU before production use. The first run downloads model weights into the persistent `wan-model-cache` volume.

References:
- [Wan 2.1 model card](https://huggingface.co/Wan-AI/Wan2.1-T2V-1.3B)
- [Diffusers Wan pipeline documentation](https://huggingface.co/docs/diffusers/v0.33.1/en/api/pipelines/wan)

## Run on a GPU host

1. Install Docker Compose and the NVIDIA Container Toolkit.
2. Add a long random `OMNI_VIDEO_TOKEN` to `ai-server/.env` (alongside the existing model token).
3. From `ai-server/`, start the optional video service with `docker compose --profile video up --build video`.
4. The service listens on port 8090 inside the private `omni-private` Docker network. It has no public port mapping.
5. Persist both `video-data` and `wan-model-cache`; losing `video-data` loses queued job metadata and generated files.
6. Route requests through a trusted gateway. The gateway must set `X-OMNI-User-ID` from its verified Firebase identity; never trust a browser-supplied owner ID.

Example request from a trusted container on the private network:

```sh
curl -X POST http://video:8090/v1/videos \
  -H "Authorization: Bearer $OMNI_VIDEO_TOKEN" \
  -H "X-OMNI-User-ID: firebase-uid-from-verified-token" \
  -H "Content-Type: application/json" \
  -d '{"prompt":"A cinematic aerial view of a tropical island at sunrise, gentle waves and moving clouds","seed":42}'
```

Poll the returned status URL using the same two headers. Download from its content URL only after status becomes `succeeded`.

## Operational constraints

- SQLite provides durable single-host queue metadata, not multi-host scheduling. Run exactly one service replica against this database.
- A process restart requeues jobs marked running. A job may therefore be regenerated after a crash; exactly-once GPU execution is not guaranteed.
- Generated MP4 files and model weights are stored on persistent local volumes. This first version does not yet integrate R2/S3 object storage or retention cleanup.
- The API token is a private service credential. Do not put it in browser code or expose this port publicly.
- The existing Qwen LLM and Wan video model are separate GPU workloads. Do not schedule them concurrently on one GPU unless measured VRAM headroom supports both; a separate GPU host is recommended. The video Compose service is opt-in for this reason.
- The gateway-to-video proxy and browser workflow integration are not wired yet. The service is not currently reachable from the public website.
- This source implementation has not yet been run against a provisioned GPU. A successful CI build or unit test does not prove real video generation. Verify on the target GPU before advertising the feature as live.
