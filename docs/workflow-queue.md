# OMNI workflow queue

Workflow runs are persisted in D1 and processed by the Worker's scheduled handler. This is a D1-backed polling queue, not a Cloudflare Queues binding.

## Request lifecycle

1. An authenticated `POST /api/flows/:flowId/run` validates the graph and inserts a `queued` execution. It returns HTTP `202` with the execution ID and polling URL.
2. The Cron Trigger invokes `scheduled()` once per minute.
3. The worker atomically claims one eligible execution with a conditional `UPDATE ... RETURNING` statement.
4. One generation node is advanced per scheduled invocation. `llm.generate` calls the private OMNI inference host. `video.generate` submits to the private GPU service using a deterministic idempotency key, then polls its durable job status on later ticks.
5. Clients poll `GET /api/flows/:flowId/executions/:executionId`. Cancellation uses `POST /api/flows/:flowId/executions/:executionId/cancel`.

## Retry and recovery

- Model requests have a 60-second timeout. Video status requests use the private GPU service; a queued/running video is polled on a later cron tick.
- HTTP 429, HTTP 5xx, and network failures are retried up to three attempts with exponential backoff (60 seconds, then 120 seconds).
- Invalid node prompts and non-transient model errors fail the execution without retry.
- A running claim older than five minutes is treated as abandoned and recovered, subject to the attempt limit.
- Cancellation of a queued execution is immediate. Cancellation of a running execution is observed after its active model request returns.

## Deployment requirements

- Apply `migrations/0003_workflow_queue.sql` to the target D1 database.
- Deploy the Worker with the Cron Trigger in `wrangler.jsonc`.
- Configure `OMNI_INFERENCE_URL` and `OMNI_INFERENCE_TOKEN` as Worker secrets.
- Verify a real authenticated workflow from enqueue through terminal status before enabling this path for production users.

The current scheduler processes one model node per minute. A workflow with multiple nodes therefore advances on successive scheduled ticks. Video and media nodes still return an explicit unavailable response; they are not simulated.
