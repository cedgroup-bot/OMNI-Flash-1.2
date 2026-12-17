# OMNI Video Engine

## Goal

Provide OMNI-controlled text-to-video and image-to-video generation. The video model runs on a GPU host; Cloudflare Workers coordinate requests and must not attempt GPU inference themselves.

## Model strategy

Start with an open video model that can be self-hosted, such as Wan 2.1 T2V 1.3B. Keep the model identifier configurable so OMNI can evaluate alternatives without changing the public API. Do not describe Qwen3-4B as a video model: it is the language/reasoning model used to interpret requests, write scripts, and produce scene prompts.

Before choosing a production checkpoint, validate its license, supported Diffusers version, VRAM requirements, output quality, and commercial-use conditions. Large video models require substantial GPU memory and storage. CPU-only hosting is not a practical production target.

## Service contract

The private video service will expose:

- `GET /health` — readiness, loaded model ID, and available device.
- `POST /v1/videos` — accept a prompt, optional image input, duration, aspect ratio, seed, and output settings; return a job ID.
- `GET /v1/videos/{job_id}` — return queued/running/succeeded/failed state and progress.
- `GET /v1/videos/{job_id}/content` — stream or redirect to the completed MP4 only after authorization.

Jobs must be durable. Use a persistent queue and object storage for generated media; do not keep job state or MP4 files only in process memory or a container filesystem.

## Security

- Keep the video service private; expose it only through the authenticated OMNI gateway.
- Never put model credentials or storage credentials in browser JavaScript.
- Validate prompt length, duration, dimensions, content type, and upload size at both gateway and service.
- Apply per-user quotas and concurrency limits before scheduling GPU work.
- Use unguessable job IDs and verify ownership on status and download requests.
- Set retention and deletion policies for uploaded source images and generated videos.

## Deployment prerequisites

A GPU host with a compatible NVIDIA driver/runtime, sufficient VRAM for the selected checkpoint, persistent model cache, persistent job queue, and object storage is required. The repository alone cannot provision GPU hardware. No video is generated until this service is deployed and its private endpoint is connected.

## Acceptance tests

1. Health reports not-ready until weights are loaded.
2. Invalid requests are rejected before GPU scheduling.
3. A valid request returns a job ID without blocking the HTTP request.
4. Job status moves through queued, running, and succeeded/failed.
5. A successful job produces a playable MP4 with the requested aspect ratio.
6. A user cannot inspect or download another user's job.
7. Worker/service restart does not lose queued job metadata.
8. Failed jobs expose a safe error and can be retried without duplicating completed outputs.
