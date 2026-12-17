import { readFileSync } from "node:fs";
import { Script } from "node:vm";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const html = read("../ai.html");
const worker = read("../worker/index.ts");
const gateway = read("../ai-server/gateway/main.py");
const compose = read("../ai-server/docker-compose.yml");
const videoEnv = read("../ai-server/.env.example");
const videoSmoke = read("../ai-server/smoke_test_video.py");
const home = read("../index.html");
const wrangler = read("../wrangler.jsonc");
const queue = read("../worker/workflow-queue.ts");
const archive = read("../worker/media-archive.ts");
const archiveMigration = read("../migrations/0002_media_archive.sql");
const queueMigration = read("../migrations/0003_workflow_queue.sql");

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

assert(html.includes('fetch("/api/ai/chat"'), "AI page must call the same-origin OMNI Worker route.");
assert(html.includes('fetch("/api/ai/health"'), "AI page must check backend configuration.");
assert(html.includes("No Puter login"), "AI page must clearly state no Puter login is required.");
const providerSdk = /js\.puter\.com|puter\.(ai|ui)|openrouter|generativelanguage\.googleapis\.com|api\.openai\.com/i;
assert(!providerSdk.test(html), "Third-party inference SDK or endpoint found in AI page.");
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
assert(scripts.length === 1, "Expected one inline AI page script.");
new Script(scripts[0][1], { filename: "ai.html" });
assert(worker.includes('path==="/api/ai/health"'), "Worker health route missing.");
assert(worker.includes('path==="/api/ai/chat"'), "Worker chat route missing.");
assert(worker.includes("OMNI_INFERENCE_URL") && worker.includes("OMNI_INFERENCE_TOKEN"), "Worker must use private inference secrets.");
assert(worker.includes("Authorization"), "Worker must authenticate to the private model gateway.");
assert(worker.includes("AI_RATE_LIMITER") && wrangler.includes('"name": "AI_RATE_LIMITER"'), "Anonymous AI rate limiting must be configured.");
assert(gateway.includes("hmac.compare_digest"), "Gateway must compare the shared token safely.");
assert(gateway.includes("MAX_MESSAGES") && gateway.includes("MAX_MESSAGE_CHARS"), "Gateway request validation missing.");
assert(compose.includes("Qwen/Qwen3-4B-Instruct-2507") && compose.includes("vllm/vllm-openai"), "Self-hosted model runtime missing.");
assert(compose.includes('127.0.0.1:8080:8080'), "Gateway must not bind to all host interfaces by default.");
assert(!providerSdk.test(html + worker + gateway), "Retired third-party inference integration found.");
assert(home.includes('href="/ai.html"'), "Workspace homepage must link to OMNI AI.");
assert(worker.includes('path==="/api/flows"&&request.method==="POST"'), "Authenticated workflow creation route missing.");
assert(worker.includes("function orderFlow"), "Workflow DAG ordering validator missing.");
assert(worker.includes("async function handleAi"), "AI handler declaration must be valid TypeScript.");
assert(!worker.includes("\\nasync function handleAi"), "Worker must not contain an escaped newline before the AI handler.");
assert(worker.includes("executions|run)(?:\\/([0-9a-f-]+))?"), "Workflow execution detail route must capture the execution ID.");
assert(worker.includes("OMNI_INFERENCE_URL?.replace("), "Inference URL must be normalized before calling the model gateway.");
assert(worker.includes("Workflow graph contains a cycle"), "Workflow cycle rejection missing.");
assert(worker.includes('sub==="run"&&request.method==="POST"'), "Workflow execution route missing.");
assert(worker.includes("workflow_node_runs"), "Per-node execution persistence missing.");
assert(worker.includes("NODE_SERVICE_UNAVAILABLE"), "Unsupported video/media nodes must fail explicitly.");
assert(worker.includes("INFERENCE_NOT_CONFIGURED"), "Workflow must not report fake success without inference.");
assert((worker + queue).includes("status='succeeded'"), "Workflow success state persistence missing.");
assert((worker + queue).includes("status='failed'"), "Workflow failure state persistence missing.");
console.log("OMNI Core self-hosted AI checks passed.");

assert(worker.includes('status:\\"queued\\"') || worker.includes("'queued'"), "Workflow run must enqueue rather than execute inline.");
assert(worker.includes('processWorkflowQueue(env)'), "Scheduled worker must invoke the queue processor.");
assert(worker.includes('flowMatch[4]==="cancel"'), "Workflow execution cancellation route missing.");
assert(worker.includes("},202);"), "Workflow run must return HTTP 202 Accepted after enqueue.");
assert(wrangler.includes('"crons": ["* * * * *"]'), "D1 queue polling Cron Trigger missing.");
assert(queue.includes("UPDATE workflow_executions SET status='running'") && queue.includes("RETURNING id"), "Queue claim must atomically claim one queued job.");
assert(queue.includes("AbortSignal.timeout(60000)"), "Model node execution must have a bounded timeout.");
assert(queue.includes("cancel_requested"), "Queue worker must observe cancellation requests.");
assert(queue.includes("next_attempt_at") && queue.includes("max_attempts"), "Queue retry scheduling and attempt bounds missing.");
assert(queue.includes("attempt_count < job.max_attempts"), "Transient retry limit missing.");
assert(queueMigration.includes("claimed_at") && queueMigration.includes("next_attempt_at") && queueMigration.includes("node_index"), "Queue persistence migration missing lease, retry, and progress state.");

assert(worker.includes("archiveMediaOutput") && worker.includes("getArchivedMediaResponse"), "Worker must archive and serve completed media through R2.");
assert(queue.includes("archiveMediaOutput"), "Workflow assembly nodes must archive completed MP4s.");
assert(archive.includes("MEDIA_ARCHIVE.put") && archive.includes("MEDIA_ARCHIVE.get"), "R2 archive adapter must write and read media objects.");
assert(archive.includes("owner_uid") && archive.includes("output_id"), "R2 archive metadata must bind each object to its owner and output.");
assert(archive.includes("stored.size !== sizeBytes"), "R2 archive must verify stored size against the validated MP4.");
assert(archive.includes("object.customMetadata?.owner_uid !== ownerUid"), "R2 downloads must verify object ownership metadata.");
assert(archiveMigration.includes("PRIMARY KEY(owner_uid, output_id)") && archiveMigration.includes("object_key TEXT NOT NULL UNIQUE"), "D1 archive index must enforce owner-scoped unique media records.");
console.log("OMNI durable media archive checks passed.");

assert(videoEnv.includes("OMNI_VIDEO_TOKEN=") && videoEnv.includes("OMNI_MODEL_TOKEN="), "GPU environment template must define separate model and video secrets.");
assert(compose.includes('profiles: ["video"]') && compose.includes("OMNI_VIDEO_TOKEN"), "Docker Compose must provide the private GPU video service.");
assert(videoSmoke.includes("/v1/videos") && videoSmoke.includes("ffprobe") && videoSmoke.includes("sha256"), "GPU smoke test must generate, inspect, and hash a real MP4.");
