# OMNI Workflow Engine

## Goal

Turn natural-language requests into explicit, inspectable workflows. The language model proposes a plan; a deterministic orchestrator validates and executes it. The model must never be allowed to invent arbitrary server-side commands or execute raw generated code.

## First workflow types

- Text: prompt, summarize, rewrite, classify, extract structured data.
- Image: prompt preparation and image-generation task submission.
- Video: script, scene breakdown, text-to-video/image-to-video job submission, render, and export.
- Audio: narration script and audio-generation task submission.
- Assembly: combine authorized media assets into a final MP4.

## Workflow data model

A workflow contains an ID, owner, title, version, input schema, ordered nodes, edges, and timestamps. A node has an allowlisted type, validated configuration, input references, output references, status, retry count, and error summary.

Node states: `pending`, `queued`, `running`, `succeeded`, `failed`, `cancelled`.

Execution states: `draft`, `queued`, `running`, `succeeded`, `failed`, `cancelled`.

## Execution rules

1. Convert the user's request into a proposed JSON plan.
2. Validate the plan against a strict schema and allowlisted node types.
3. Validate graph references and reject cycles unless a future explicit loop node is implemented.
4. Persist the workflow and execution before starting work.
5. Execute only nodes whose dependencies succeeded.
6. Persist every state transition and output reference.
7. Retry only retryable failures, with bounded attempts and backoff.
8. Support cancellation and safe resume after worker restart.
9. Keep generated assets in object storage and store metadata/ownership in the database.
10. Enforce user quotas, timeouts, concurrency limits, and audit events.

## Initial node registry

- `llm.generate`: call OMNI Core language inference.
- `video.generate`: submit and poll a job on the private OMNI Video Engine. Workflow submissions use a stable idempotency key so Worker retries do not create duplicate GPU jobs; successful outputs are downloaded through an authenticated, owner-checked Worker route.
- `media.inspect`: inspect an earlier generated video or an uploaded audio asset using FFprobe.
- `media.assemble`: resolve earlier video-generation nodes in an explicit scene order, apply FFmpeg transitions, optionally add an uploaded narration/music track, and persist a validated MP4.
- `output.publish`: planned; not executable yet.

Node configuration is data, never executable JavaScript or shell commands. The workflow runner must not accept arbitrary URLs, shell arguments, or user-provided code. Media nodes call only the private OMNI Video/Media service with owner-scoped IDs; FFmpeg arguments are built by the server, never supplied by the model.

## Prompt-to-MP4 workflow contract

For a script-first workflow, configure the `llm.generate` node to return JSON only, with a `scenes` array. Each scene must include a concise `visual_prompt` field. Example model output:

```json
{
  "title": "Island sunrise",
  "scenes": [
    {"visual_prompt": "Wide aerial shot of a tropical island at sunrise, gentle waves, cinematic natural light."},
    {"visual_prompt": "Low camera tracking along a white sand beach as palm trees move in the breeze."}
  ]
}
```

Create one `video.generate` node per scene. Set `prompt_from_node` to the script node ID and `scene_index` to its zero-based scene index. Connect each video node after the script node. Then add a `media.assemble` node after all video nodes; set `scene_node_ids` in the intended edit order, plus optional `audio_asset_id` and transition settings. The assembler stores a stable idempotency key per workflow execution/node so a retried Worker request can reuse the completed MP4 instead of rendering it again.

The audio asset must first be uploaded to the private media service using `POST /v1/media/assets`; the returned asset ID is supplied to the assembly node. Scene order is explicit and deterministic. A script node does not automatically create arbitrary graph nodes: the workflow definition must declare the bounded scene nodes it intends to execute.

## Production requirements

Use durable persistence and a queue (for example, Cloudflare Queues plus D1 metadata, or a dedicated queue service), object storage for assets, per-user ownership checks, idempotency keys, bounded retries, and observable job progress. A browser-only flow editor is not the execution engine.

## Acceptance tests

- Reject malformed plans, unknown node types, missing dependencies, and cycles.
- Execute independent nodes concurrently only within configured limits.
- Resume queued/running jobs after restart without duplicating completed work.
- Enforce ownership for workflow, execution, and asset reads.
- Cancel pending work and propagate cancellation to supported model jobs.
- Record timing, usage, failure reason, and output asset metadata for every node.
- End-to-end test: prompt -> script -> scenes -> video jobs -> FFprobe inspection -> FFmpeg scene assembly and transitions -> narration/music mix -> final MP4 validation -> owner-protected download.
