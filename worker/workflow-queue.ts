import { archiveMediaOutput, type MediaOutputMetadata } from "./media-archive";
type QueueEnv = {
 DB: D1Database;
 MEDIA_ARCHIVE?: R2Bucket;
 OMNI_INFERENCE_URL?: string;
 OMNI_INFERENCE_TOKEN?: string;
 OMNI_VIDEO_URL?: string;
 OMNI_VIDEO_TOKEN?: string;
};
type QueueNode = { id: string; type: string; config?: Record<string, unknown> };
type QueueEdge = { from: string; to: string };
type QueueJob = {
 id: string; workflow_id: string; owner_uid: string; input_json: string;
 definition_json: string; node_index: number; outputs_json: string;
 cancel_requested: number; attempt_count: number; max_attempts: number;
};
const stamp = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
function topologicalOrder(nodes: QueueNode[], edges: QueueEdge[]): QueueNode[] | null {
 const byId = new Map(nodes.map(node => [node.id, node]));
 const degree = new Map(nodes.map(node => [node.id, 0]));
 const next = new Map(nodes.map(node => [node.id, [] as string[]]));
 for (const edge of edges) {
  if (!byId.has(edge.from) || !byId.has(edge.to) || edge.from === edge.to) return null;
  next.get(edge.from)!.push(edge.to);
  degree.set(edge.to, degree.get(edge.to)! + 1);
 }
 const ready = nodes.filter(node => degree.get(node.id) === 0).map(node => node.id);
 const ordered: QueueNode[] = [];
 while (ready.length) {
  const current = ready.shift()!;
  ordered.push(byId.get(current)!);
  for (const target of next.get(current)!) {
   degree.set(target, degree.get(target)! - 1);
   if (degree.get(target) === 0) ready.push(target);
  }
 }
 return ordered.length === nodes.length ? ordered : null;
}
async function retryOrFail(env: QueueEnv, job: QueueJob, message: string, retryable: boolean) {
 const retry = retryable && job.attempt_count < job.max_attempts;
 if (retry) {
  const delaySeconds = Math.min(60 * 2 ** Math.max(0, job.attempt_count - 1), 900);
  await env.DB.prepare(`UPDATE workflow_executions SET status='queued',claimed_at=NULL,next_attempt_at=strftime('%Y-%m-%dT%H:%M:%fZ','now', '+' || ? || ' seconds'),last_error=?,error_code='TRANSIENT_UPSTREAM_ERROR',error_message=? WHERE id=? AND status='running'`)
   .bind(delaySeconds, message.slice(0, 500), message.slice(0, 500), job.id).run();
  return;
 }
 await env.DB.prepare(`UPDATE workflow_node_runs SET status='failed',error_message=?,finished_at=${stamp} WHERE execution_id=? AND status='running'`)
  .bind(message.slice(0, 500), job.id).run();
 await env.DB.prepare(`UPDATE workflow_executions SET status='failed',error_code='NODE_EXECUTION_FAILED',error_message=?,last_error=?,finished_at=${stamp},claimed_at=NULL WHERE id=? AND status='running'`)
  .bind(message.slice(0, 500), message.slice(0, 500), job.id).run();
}
export async function processWorkflowQueue(env: QueueEnv): Promise<void> {
 // Recover only leases older than five minutes; an active invocation has a shorter fetch timeout.
 await env.DB.prepare(`UPDATE workflow_executions SET status=CASE WHEN attempt_count < max_attempts THEN 'queued' ELSE 'failed' END,claimed_at=NULL,next_attempt_at=${stamp},error_code=CASE WHEN attempt_count < max_attempts THEN error_code ELSE 'WORKER_LEASE_EXPIRED' END,error_message=CASE WHEN attempt_count < max_attempts THEN error_message ELSE 'Worker lease expired after repeated attempts.' END,finished_at=CASE WHEN attempt_count < max_attempts THEN NULL ELSE ${stamp} END WHERE status='running' AND claimed_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-5 minutes')`).run();
 const job = await env.DB.prepare(`UPDATE workflow_executions SET status='running',claimed_at=${stamp},attempt_count=attempt_count+1,started_at=COALESCE(started_at,${stamp}) WHERE id=(SELECT id FROM workflow_executions WHERE status='queued' AND (next_attempt_at IS NULL OR next_attempt_at <= ${stamp}) ORDER BY created_at LIMIT 1) AND status='queued' RETURNING id,workflow_id,owner_uid,input_json,node_index,outputs_json,cancel_requested,attempt_count,max_attempts`).first<Omit<QueueJob,"definition_json">>();
 if (!job) return;
 const workflow = await env.DB.prepare("SELECT definition_json FROM workflows WHERE id=? AND owner_uid=?").bind(job.workflow_id, job.owner_uid).first<{definition_json:string}>();
 if (!workflow) {
  await env.DB.prepare(`UPDATE workflow_executions SET status='failed',error_code='WORKFLOW_NOT_FOUND',error_message='Workflow was deleted before execution.',finished_at=${stamp},claimed_at=NULL WHERE id=?`).bind(job.id).run();
  return;
 }
 const input = JSON.parse(job.input_json) as Record<string, unknown>;
 const outputs = JSON.parse(job.outputs_json || "{}") as Record<string, unknown>;
 const definition = JSON.parse(workflow.definition_json) as {nodes:QueueNode[];edges:QueueEdge[]};
 const ordered = topologicalOrder(definition.nodes, definition.edges);
 if (!ordered || ordered.some(node => !["llm.generate","video.generate","media.inspect","media.assemble"].includes(node.type))) {
  await env.DB.prepare(`UPDATE workflow_executions SET status='failed',error_code='NODE_SERVICE_UNAVAILABLE',error_message='This queue worker supports LLM, video generation, media inspection, and media assembly nodes.',finished_at=${stamp},claimed_at=NULL WHERE id=?`).bind(job.id).run();
  return;
 }
 if (job.cancel_requested) {
  await env.DB.prepare(`UPDATE workflow_executions SET status='cancelled',finished_at=${stamp},claimed_at=NULL WHERE id=? AND status='running'`).bind(job.id).run();
  await env.DB.prepare(`UPDATE workflow_node_runs SET status='skipped',error_message='Execution cancelled.',finished_at=${stamp} WHERE execution_id=? AND status='running'`).bind(job.id).run();
  return;
 }
 if (job.node_index >= ordered.length) {
  await env.DB.prepare(`UPDATE workflow_executions SET status='succeeded',output_json=?,finished_at=${stamp},claimed_at=NULL,error_code=NULL,error_message=NULL WHERE id=? AND status='running'`).bind(JSON.stringify(outputs), job.id).run();
  return;
 }
 const node = ordered[job.node_index];
 let promptText = typeof node.config?.prompt === "string" ? node.config.prompt.trim() : "";
 if (node.type === "video.generate" && !promptText
     && typeof node.config?.prompt_from_node === "string"
     && Number.isInteger(node.config?.scene_index)) {
  const source = outputs[node.config.prompt_from_node] as {text?:unknown} | undefined;
  if (typeof source?.text === "string") {
   try {
    const raw = source.text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    const script = JSON.parse(raw) as {scenes?:Array<{visual_prompt?:unknown;prompt?:unknown}>};
    const scene = script.scenes?.[Number(node.config.scene_index)];
    const resolved = scene?.visual_prompt ?? scene?.prompt;
    promptText = typeof resolved === "string" ? resolved.trim() : "";
   } catch {
    promptText = "";
   }
  }
 }
 if (["llm.generate","video.generate"].includes(node.type)
     && (!promptText || promptText.length > 12000)) {
  await retryOrFail(env, {...job,definition_json:workflow.definition_json}, "Node " + node.id + " requires a valid prompt or a valid AI-script scene reference.", false);
  return;
 }

 if (node.type === "video.generate") {
  const videoBase = env.OMNI_VIDEO_URL?.replace(/\/+$/, "");
  if (!videoBase || !env.OMNI_VIDEO_TOKEN || !videoBase.startsWith("https://")) {
   await retryOrFail(env, {...job,definition_json:workflow.definition_json}, "Private OMNI Video service is not configured with an HTTPS URL and token.", false);
   return;
  }
  const existing = await env.DB.prepare(
   "SELECT output_json FROM workflow_node_runs WHERE execution_id=? AND node_id=?"
  ).bind(job.id,node.id).first<{output_json:string|null}>();
  let videoJobId: string;
  if (!existing?.output_json) {
   const submitted = await fetch(videoBase + "/v1/videos", {
    method:"POST",
    headers:{
     "Authorization":"Bearer " + env.OMNI_VIDEO_TOKEN,
     "X-OMNI-User-ID":job.owner_uid,
     "Idempotency-Key":job.id + ":" + node.id,
     "Content-Type":"application/json"
    },
    body:JSON.stringify({prompt:promptText})
   });
   if (!submitted.ok) {
    await retryOrFail(env, {...job,definition_json:workflow.definition_json},
     "Video service returned HTTP " + submitted.status + " while submitting node " + node.id + ".",
     submitted.status===429 || submitted.status>=500);
    return;
   }
   const created = await submitted.json() as {id?:unknown};
   if (typeof created.id !== "string" || !created.id) {
    await retryOrFail(env, {...job,definition_json:workflow.definition_json},
     "Video service returned an invalid job identifier.", false);
    return;
   }
   videoJobId=created.id;
  } else {
   const prior = JSON.parse(existing.output_json) as {video_job_id?:unknown};
   if (typeof prior.video_job_id !== "string" || !prior.video_job_id) {
    await retryOrFail(env, {...job,definition_json:workflow.definition_json},
     "Stored video node state is invalid.", false);
    return;
   }
   videoJobId=prior.video_job_id;
  }

  const statusResponse = await fetch(videoBase + "/v1/videos/" + encodeURIComponent(videoJobId), {
   headers:{"Authorization":"Bearer " + env.OMNI_VIDEO_TOKEN,"X-OMNI-User-ID":job.owner_uid},
   signal:AbortSignal.timeout(15000)
  });
  if (!statusResponse.ok) {
   await retryOrFail(env, {...job,definition_json:workflow.definition_json},
    "Video service returned HTTP " + statusResponse.status + " while checking node " + node.id + ".",
    statusResponse.status===429 || statusResponse.status>=500);
   return;
  }
  const videoStatus = await statusResponse.json() as {status?:unknown;progress?:unknown;error_code?:unknown};
  const nodeOutput:Record<string,unknown>={video_job_id:videoJobId,status:videoStatus.status,progress:videoStatus.progress};
  await env.DB.prepare(`INSERT INTO workflow_node_runs(id,execution_id,node_id,status,input_json,output_json)
   VALUES(?,?,?,'running',?,?) ON CONFLICT(execution_id,node_id) DO UPDATE SET
   status='running',output_json=excluded.output_json,finished_at=NULL`)
   .bind(crypto.randomUUID(),job.id,node.id,JSON.stringify({prompt:promptText}),JSON.stringify(nodeOutput)).run();

  if (videoStatus.status === "queued" || videoStatus.status === "running") {
   await env.DB.prepare(`UPDATE workflow_executions SET status='queued',claimed_at=NULL,
    next_attempt_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','+60 seconds') WHERE id=? AND status='running'`)
    .bind(job.id).run();
   return;
  }
  if (videoStatus.status !== "succeeded") {
   const message="Video generation failed for node " + node.id + ".";
   await env.DB.prepare(`UPDATE workflow_node_runs SET status='failed',error_message=?,finished_at=${stamp} WHERE execution_id=? AND node_id=?`)
    .bind(message,job.id,node.id).run();
   await env.DB.prepare(`UPDATE workflow_executions SET status='failed',error_code='VIDEO_GENERATION_FAILED',error_message=?,finished_at=${stamp},claimed_at=NULL WHERE id=? AND status='running'`)
    .bind(message,job.id).run();
   return;
  }

  const contentUrl="/api/flows/"+job.workflow_id+"/executions/"+job.id+"/nodes/"+node.id+"/content";
  const completedOutput={video_job_id:videoJobId,status:"succeeded",content_url:contentUrl};
  outputs[node.id]=completedOutput;
  await env.DB.prepare(`UPDATE workflow_node_runs SET status='succeeded',output_json=?,finished_at=${stamp} WHERE execution_id=? AND node_id=?`)
   .bind(JSON.stringify(completedOutput),job.id,node.id).run();
  const nextVideoIndex=job.node_index+1;
  const videoComplete=nextVideoIndex>=ordered.length;
  await env.DB.prepare(`UPDATE workflow_executions SET status=?,node_index=?,outputs_json=?,output_json=?,attempt_count=0,claimed_at=NULL,next_attempt_at=${stamp},error_code=NULL,error_message=NULL,last_error=NULL,finished_at=CASE WHEN ? THEN ${stamp} ELSE NULL END WHERE id=? AND status='running'`)
   .bind(videoComplete?"succeeded":"queued",nextVideoIndex,JSON.stringify(outputs),videoComplete?JSON.stringify(outputs):null,videoComplete?1:0,job.id).run();
  return;
 }

 if (node.type === "media.inspect" || node.type === "media.assemble") {
  const mediaBase = env.OMNI_VIDEO_URL?.replace(/\/+$/, "");
  if (!mediaBase || !env.OMNI_VIDEO_TOKEN || !mediaBase.startsWith("https://")) {
   await retryOrFail(env, {...job,definition_json:workflow.definition_json}, "Private OMNI Media service is not configured.", false);
   return;
  }
  const config = node.config || {};
  let endpoint: string;
  let mediaPayload: Record<string, unknown>;
  if (node.type === "media.inspect") {
   const sourceNodeId = config.video_node_id;
   const sourceOutput = typeof sourceNodeId === "string" ? outputs[sourceNodeId] as {video_job_id?:unknown} | undefined : undefined;
   const videoJobId = typeof config.video_job_id === "string" ? config.video_job_id : sourceOutput?.video_job_id;
   if (typeof videoJobId === "string" && videoJobId) mediaPayload = {video_job_id: videoJobId};
   else if (typeof config.audio_asset_id === "string") mediaPayload = {audio_asset_id: config.audio_asset_id};
   else {
    await retryOrFail(env, {...job,definition_json:workflow.definition_json}, "media.inspect requires a prior video_node_id, video_job_id, or audio_asset_id.", false);
    return;
   }
   endpoint = "/v1/media/inspect";
  } else {
   const sceneNodeIds = Array.isArray(config.scene_node_ids) ? config.scene_node_ids : ordered.slice(0, job.node_index).filter(item => item.type === "video.generate").map(item => item.id);
   const scenes = sceneNodeIds.map((sourceId) => {
    const source = typeof sourceId === "string" ? outputs[sourceId] as {video_job_id?:unknown} | undefined : undefined;
    return source && typeof source.video_job_id === "string" ? {video_job_id: source.video_job_id} : null;
   }).filter((item): item is {video_job_id:string} => item !== null);
   if (!scenes.length || scenes.length !== sceneNodeIds.length) {
    await retryOrFail(env, {...job,definition_json:workflow.definition_json}, "media.assemble requires completed video nodes in scene_node_ids.", false);
    return;
   }
   mediaPayload = {
    scenes,
    idempotency_key:job.id + ":" + node.id,
    ...(typeof config.audio_asset_id === "string" ? {audio_asset_id:config.audio_asset_id} : {}),
    ...(typeof config.width === "number" ? {width:config.width} : {}),
    ...(typeof config.height === "number" ? {height:config.height} : {}),
    ...(typeof config.fps === "number" ? {fps:config.fps} : {}),
    ...(typeof config.transition === "string" ? {transition:config.transition} : {}),
    ...(typeof config.transition_seconds === "number" ? {transition_seconds:config.transition_seconds} : {}),
   };
   endpoint = "/v1/media/assemble";
  }
  try {
   const response = await fetch(mediaBase + endpoint, {
    method:"POST",
    headers:{"Authorization":"Bearer " + env.OMNI_VIDEO_TOKEN,"X-OMNI-User-ID":job.owner_uid,"Content-Type":"application/json"},
    signal:AbortSignal.timeout(120000),
    body:JSON.stringify(mediaPayload)
   });
   if (!response.ok) {
    await retryOrFail(env, {...job,definition_json:workflow.definition_json},
     "OMNI Media service returned HTTP " + response.status + " for node " + node.id + ".",
     response.status===429 || response.status>=500);
    return;
   }
   const responseBody = await response.json() as {metadata?:unknown;output?:unknown};
   const rawNodeOutput = node.type === "media.inspect" ? responseBody.metadata : responseBody.output;
   if (!rawNodeOutput || typeof rawNodeOutput !== "object") {
    await retryOrFail(env, {...job,definition_json:workflow.definition_json}, "OMNI Media service returned invalid metadata for node " + node.id + ".", false);
    return;
   }
   let nodeOutput: Record<string,unknown>;
   if(node.type==="media.assemble"){
    const archiveStatus=await archiveMediaOutput(env,job.owner_uid,rawNodeOutput as MediaOutputMetadata);
    nodeOutput={...rawNodeOutput as Record<string,unknown>,media_output_id:(rawNodeOutput as {id?:unknown}).id,content_url:"/api/flows/"+job.workflow_id+"/executions/"+job.id+"/nodes/"+node.id+"/content",archive_status:archiveStatus};
   }else{
    nodeOutput=rawNodeOutput as Record<string,unknown>;
   }
   outputs[node.id] = nodeOutput;
   await env.DB.prepare(`INSERT INTO workflow_node_runs(id,execution_id,node_id,status,input_json,output_json)
    VALUES(?,?,?,'succeeded',?,?) ON CONFLICT(execution_id,node_id) DO UPDATE SET
    status='succeeded',input_json=excluded.input_json,output_json=excluded.output_json,error_message=NULL,finished_at=${stamp}`)
    .bind(crypto.randomUUID(),job.id,node.id,JSON.stringify(mediaPayload),JSON.stringify(nodeOutput)).run();
   const nextIndex = job.node_index + 1;
   const complete = nextIndex >= ordered.length;
   await env.DB.prepare(`UPDATE workflow_executions SET status=?,node_index=?,outputs_json=?,output_json=?,attempt_count=0,claimed_at=NULL,next_attempt_at=${stamp},error_code=NULL,error_message=NULL,last_error=NULL,finished_at=CASE WHEN ? THEN ${stamp} ELSE NULL END WHERE id=? AND status='running'`)
    .bind(complete?"succeeded":"queued",nextIndex,JSON.stringify(outputs),complete?JSON.stringify(outputs):null,complete?1:0,job.id).run();
   return;
  } catch (error) {
   const message = error instanceof Error ? error.message : "OMNI Media request failed.";
   await retryOrFail(env, {...job,definition_json:workflow.definition_json}, message, true);
   return;
  }
 }

 const baseUrl = env.OMNI_INFERENCE_URL?.replace(/\/+$/, "");
 if (!baseUrl || !env.OMNI_INFERENCE_TOKEN) {
  await retryOrFail(env, {...job,definition_json:workflow.definition_json}, "Self-hosted inference is not configured.", false);
  return;
 }
 const nodeInput = JSON.stringify({workflow_input:input,previous_outputs:outputs});
 await env.DB.prepare(`INSERT INTO workflow_node_runs(id,execution_id,node_id,status,input_json) VALUES(?,?,?,'running',?) ON CONFLICT(execution_id,node_id) DO UPDATE SET status='running',input_json=excluded.input_json,output_json=NULL,error_message=NULL,started_at=${stamp},finished_at=NULL`)
  .bind(crypto.randomUUID(), job.id, node.id, nodeInput).run();
 try {
  const upstream = await fetch(baseUrl + "/v1/chat/completions", {
   method:"POST",
   headers:{"Authorization":"Bearer " + env.OMNI_INFERENCE_TOKEN,"Content-Type":"application/json"},
   signal:AbortSignal.timeout(60000),
   body:JSON.stringify({model:"omni-core",messages:[
    {role:"system",content:"You are an execution node in the OMNI workflow engine. Return the requested result directly."},
    {role:"user",content:promptText + "\n\nWorkflow input: " + JSON.stringify(input) + "\n\nPrevious node outputs: " + JSON.stringify(outputs)}
   ],max_tokens:900,temperature:0.7,stream:false})
  });
  if (!upstream.ok) {
   const retryable = upstream.status === 429 || upstream.status >= 500;
   await retryOrFail(env, {...job,definition_json:workflow.definition_json}, "Inference service returned HTTP " + upstream.status + " for node " + node.id + ".", retryable);
   return;
  }
  const cancellation = await env.DB.prepare("SELECT cancel_requested FROM workflow_executions WHERE id=? AND status='running'").bind(job.id).first<{cancel_requested:number}>();
  if (cancellation?.cancel_requested) {
   await env.DB.prepare(`UPDATE workflow_node_runs SET status='skipped',error_message='Execution cancelled.',finished_at=${stamp} WHERE execution_id=? AND node_id=?`).bind(job.id,node.id).run();
   await env.DB.prepare(`UPDATE workflow_executions SET status='cancelled',finished_at=${stamp},claimed_at=NULL WHERE id=? AND status='running'`).bind(job.id).run();
   return;
  }
  const result = await upstream.json() as {choices?:{message?:{content?:unknown}}[]};
  const content = result.choices?.[0]?.message?.content;
  if (typeof content !== "string") {
   await retryOrFail(env, {...job,definition_json:workflow.definition_json}, "Inference service returned no text for node " + node.id + ".", false);
   return;
  }
  outputs[node.id] = {text:content};
  await env.DB.prepare(`UPDATE workflow_node_runs SET status='succeeded',output_json=?,finished_at=${stamp} WHERE execution_id=? AND node_id=?`).bind(JSON.stringify(outputs[node.id]),job.id,node.id).run();
  const nextIndex = job.node_index + 1;
  const complete = nextIndex >= ordered.length;
  await env.DB.prepare(`UPDATE workflow_executions SET status=?,node_index=?,outputs_json=?,output_json=?,attempt_count=0,claimed_at=NULL,next_attempt_at=${stamp},error_code=NULL,error_message=NULL,last_error=NULL,finished_at=CASE WHEN ? THEN ${stamp} ELSE NULL END WHERE id=? AND status='running'`)
   .bind(complete ? "succeeded" : "queued",nextIndex,JSON.stringify(outputs),complete ? JSON.stringify(outputs) : null,complete ? 1 : 0,job.id).run();
 } catch (error) {
  const message = error instanceof Error ? error.message : "Inference request failed.";
  await retryOrFail(env, {...job,definition_json:workflow.definition_json}, message, true);
 }
}
