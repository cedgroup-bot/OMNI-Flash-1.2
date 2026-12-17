import { archiveMediaOutput, getArchivedMediaResponse, getMediaArchiveStatus, type MediaOutputMetadata } from "./media-archive";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { processWorkflowQueue } from "./workflow-queue";
interface Env { DB:D1Database; ASSETS:Fetcher; MEDIA_ARCHIVE?:R2Bucket; FIREBASE_PROJECT_ID?:string; OMNI_INFERENCE_URL?:string; OMNI_INFERENCE_TOKEN?:string; OMNI_VIDEO_URL?:string; OMNI_VIDEO_TOKEN?:string; AI_RATE_LIMITER:RateLimit }
interface Auth { uid:string; email:string }
const firebaseKeys=createRemoteJWKSet(new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"));
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
const id=()=>crypto.randomUUID();
async function authenticate(request:Request,env:Env):Promise<Auth|null>{
 const header=request.headers.get("Authorization")||"";
 if(!header.startsWith("Bearer ")||!env.FIREBASE_PROJECT_ID)return null;
 try{
  const {payload}=await jwtVerify(header.slice(7),firebaseKeys,{issuer:"https://securetoken.google.com/"+env.FIREBASE_PROJECT_ID,audience:env.FIREBASE_PROJECT_ID});
  if(typeof payload.sub!=="string"||!payload.sub||typeof payload.email!=="string")return null;
  return {uid:payload.sub,email:payload.email};
 }catch{return null;}
}
async function ensureProfile(env:Env,user:Auth){
 await env.DB.prepare("INSERT INTO user_profiles(uid,email) VALUES(?,?) ON CONFLICT(uid) DO UPDATE SET email=excluded.email,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(user.uid,user.email).run();
}

type FlowNode={id:string;type:string;config?:Record<string,unknown>};
type FlowEdge={from:string;to:string};
function orderFlow(nodes:FlowNode[],edges:FlowEdge[]):FlowNode[]|null{
 const byId=new Map(nodes.map(n=>[n.id,n])),degree=new Map(nodes.map(n=>[n.id,0])),next=new Map(nodes.map(n=>[n.id,[] as string[]]));
 for(const edge of edges){if(!byId.has(edge.from)||!byId.has(edge.to)||edge.from===edge.to)return null;next.get(edge.from)!.push(edge.to);degree.set(edge.to,degree.get(edge.to)!+1);}
 const ready=nodes.filter(n=>degree.get(n.id)===0).map(n=>n.id),ordered:FlowNode[]=[];
 while(ready.length){const current=ready.shift()!;ordered.push(byId.get(current)!);for(const target of next.get(current)!){degree.set(target,degree.get(target)!-1);if(degree.get(target)===0)ready.push(target);}}
 return ordered.length===nodes.length?ordered:null;
}
async function handleAi(request:Request,env:Env):Promise<Response>{
 const ip=request.headers.get("CF-Connecting-IP")||"unknown";
 const allowance=await env.AI_RATE_LIMITER.limit({key:ip});
 if(!allowance.success)return json({error:"AI request limit reached. Please wait one minute and try again."},429);
 const url=env.OMNI_INFERENCE_URL?.replace(/\/+$/,"");
 const token=env.OMNI_INFERENCE_TOKEN;
 if(!url||!token)return json({error:"OMNI Core is not connected to its private model server yet. The self-hosted inference host must be deployed and connected."},503);
 const contentLength=Number(request.headers.get("content-length")||0);
 if(contentLength>65536)return json({error:"Request is too large."},413);
 const body=await request.json().catch(()=>null) as {messages?:unknown;max_tokens?:unknown;temperature?:unknown}|null;
 if(!body||!Array.isArray(body.messages)||body.messages.length<1||body.messages.length>40)return json({error:"Provide between 1 and 40 chat messages."},400);
 const messages:{role:string;content:string}[]=[];
 for(const message of body.messages){
  if(!message||typeof message!=="object")return json({error:"Invalid chat message."},400);
  const item=message as {role?:unknown;content?:unknown};
  if(!["system","user","assistant"].includes(String(item.role))||typeof item.content!=="string"||!item.content.trim()||item.content.length>12000)return json({error:"Each message needs a valid role and 1–12,000 characters."},400);
  messages.push({role:String(item.role),content:item.content});
 }
 const maxTokens=Math.max(32,Math.min(Number(body.max_tokens)||900,1200));
 const temperature=Math.max(0,Math.min(Number(body.temperature)||0.7,1.2));
 try{
  const upstream=await fetch(url+"/v1/chat/completions",{
   method:"POST",
   headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},
   body:JSON.stringify({model:"omni-core",messages,max_tokens:maxTokens,temperature,stream:false})
  });
  if(!upstream.ok){
   console.error("OMNI inference gateway returned",upstream.status);
   return json({error:upstream.status===401?"OMNI model gateway credentials are invalid.":"OMNI model server could not complete the request."},502);
  }
  return new Response(upstream.body,{status:200,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
 }catch(error){
  console.error("OMNI inference request failed",error);
  return json({error:"OMNI model server is unreachable. Check the self-hosted inference gateway."},502);
 }
}

async function videoOwnerId(capability:string):Promise<string>{
 const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(capability));
 return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
}
async function handleVideo(request:Request,env:Env):Promise<Response>{
 const base=env.OMNI_VIDEO_URL?.replace(/\/+$/,"");
 const serviceToken=env.OMNI_VIDEO_TOKEN;
 if(!base||!serviceToken)return json({error:"OMNI Video is not connected to its private GPU service yet.",code:"VIDEO_NOT_CONFIGURED"},503);
 if(!base.startsWith("https://"))return json({error:"OMNI_VIDEO_URL must be an HTTPS private tunnel URL."},503);
 const create=new URL(request.url).pathname==="/api/videos";
 let ownerId:string,accessToken:string|undefined,target:string,method=request.method,body:string|undefined,idempotencyKey:string|undefined;
 if(create){
  const raw=await request.text();
  if(raw.length>8192)return json({error:"Video request is too large."},413);
  let input:{prompt?:unknown;seed?:unknown}|null;
  try{input=JSON.parse(raw||"null") as {prompt?:unknown;seed?:unknown}|null;}catch{return json({error:"Invalid JSON request."},400);}
  if(!input||typeof input.prompt!=="string"||input.prompt.trim().length<8||input.prompt.length>4000)return json({error:"Prompt must contain 8–4,000 characters."},400);
  if(input.seed!==undefined&&(!Number.isInteger(input.seed)||Number(input.seed)<0||Number(input.seed)>2147483647))return json({error:"Seed must be an integer between 0 and 2,147,483,647."},400);
  const ip=request.headers.get("CF-Connecting-IP")||"unknown";
  const allowance=await env.AI_RATE_LIMITER.limit({key:"video-ip:"+ip});
  if(!allowance.success)return json({error:"Video generation limit reached for this network. Try again later."},429);
  idempotencyKey=request.headers.get("Idempotency-Key")||undefined;
  if(idempotencyKey&&(!/^[A-Za-z0-9:_-]{1,128}$/.test(idempotencyKey)))return json({error:"Invalid Idempotency-Key."},400);
  const existingCapability=request.headers.get("X-OMNI-Video-Token")||"";
  if(/^[a-f0-9]{64}$/.test(existingCapability)){
   accessToken=existingCapability;
   ownerId=await videoOwnerId(accessToken);
  }else{
   accessToken=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,"0")).join("");
   ownerId=await videoOwnerId(accessToken);
  }
  target=base+"/v1/videos";
  body=JSON.stringify({prompt:input.prompt.trim(),...(input.seed===undefined?{}:{seed:input.seed})});
 }else{
  const match=new URL(request.url).pathname.match(/^\/api\/videos\/([A-Za-z0-9_-]{16,128})(?:\/(content))?$/);
  if(!match)return json({error:"Not found"},404);
  if(method!=="GET")return json({error:"Method not allowed"},405);
  const capability=request.headers.get("X-OMNI-Video-Token")||"";
  if(!/^[a-f0-9]{64}$/.test(capability))return json({error:"A valid private video access token is required."},401);
  ownerId=await videoOwnerId(capability);
  target=base+"/v1/videos/"+match[1]+(match[2]?"/content":"");
 }
 try{
  const upstream=await fetch(target,{
   method,
   headers:{"Authorization":"Bearer "+serviceToken,"X-OMNI-User-ID":ownerId,...(body?{"Content-Type":"application/json"}:{}),...(idempotencyKey?{"Idempotency-Key":idempotencyKey}:{})},
   ...(body?{body}:{})
  });
  if(!upstream.ok){
   if(upstream.status===404)return json({error:"Video job not found."},404);
   if(upstream.status===409)return json({error:"Video is not ready yet."},409);
   console.error("OMNI video service returned",upstream.status);
   return json({error:upstream.status===401?"OMNI Video service credentials are invalid.":"OMNI Video service could not complete the request."},upstream.status===503?503:502);
  }
  if(create){
   const job=await upstream.json() as Record<string,unknown>;
   return json({...job,access_token:accessToken},202);
  }
  if(!new URL(request.url).pathname.endsWith("/content")){
   return new Response(upstream.body,{status:upstream.status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
  }
  return new Response(upstream.body,{status:200,headers:{
   "Content-Type":"video/mp4",
   "Content-Disposition":'attachment; filename="omni-video.mp4"',
   "Cache-Control":"private, no-store",
   "X-Content-Type-Options":"nosniff"
  }});
 }catch(error){
  console.error("OMNI video request failed",error);
  return json({error:"OMNI Video GPU service is unreachable. Check its private tunnel and GPU host."},502);
 }
}

async function handleMedia(request:Request,env:Env,ownerId:string):Promise<Response>{
 const path=new URL(request.url).pathname;
 const earlyOutputMatch=path.match(/^\/api\/media\/outputs\/([a-f0-9]{32})(?:\/(content))?$/i);
 if(earlyOutputMatch&&earlyOutputMatch[2]){
  const archived=await getArchivedMediaResponse(env,ownerId,earlyOutputMatch[1]);
  if(archived)return archived;
 }
 const base=env.OMNI_VIDEO_URL?.replace(/\/+$/,"");
 const token=env.OMNI_VIDEO_TOKEN;
 if(!base||!token||!base.startsWith("https://"))return json({error:"Private OMNI Media service is not configured."},503);
 let target:string,method=request.method,body:ArrayBuffer|string|undefined;
 const headers:Record<string,string>={"Authorization":"Bearer "+token,"X-OMNI-User-ID":ownerId};
 if(path==="/api/media/assets"&&method==="POST"){
  const length=Number(request.headers.get("content-length")||0);
  if(length>50*1024*1024)return json({error:"Audio asset exceeds the 50 MB upload limit."},413);
  body=await request.arrayBuffer();
  if(body.byteLength>50*1024*1024)return json({error:"Audio asset exceeds the 50 MB upload limit."},413);
  const contentType=request.headers.get("content-type")||"";
  const assetName=request.headers.get("X-OMNI-Asset-Name")||"narration";
  if(!contentType.startsWith("audio/"))return json({error:"An audio content type is required."},415);
  headers["Content-Type"]=contentType;
  headers["X-OMNI-Asset-Name"]=assetName.slice(0,120);
  target=base+"/v1/media/assets";
 }else if((path==="/api/media/inspect"||path==="/api/media/assemble")&&method==="POST"){
  const raw=await request.text();
  if(raw.length>65536)return json({error:"Media request exceeds 64 KB."},413);
  try{JSON.parse(raw);}catch{return json({error:"Invalid JSON request."},400);}
  headers["Content-Type"]="application/json";
  body=raw;
  target=base+(path==="/api/media/inspect"?"/v1/media/inspect":"/v1/media/assemble");
 }else{
  const match=path.match(/^\/api\/media\/outputs\/([a-f0-9]{32})(?:\/(content))?$/i);
  if(!match||method!=="GET")return json({error:"Not found"},404);
  target=base+"/v1/media/outputs/"+encodeURIComponent(match[1])+(match[2]?"/content":"");
 }
 const outputMatch=path.match(/^\/api\/media\/outputs\/([a-f0-9]{32})(?:\/(content))?$/i);
 if(outputMatch&&outputMatch[2]){
  const archived=await getArchivedMediaResponse(env,ownerId,outputMatch[1]);
  if(archived)return archived;
 }
 try{
  const upstream=await fetch(target,{method,headers,...(body===undefined?{}:{body}),signal:AbortSignal.timeout(120000)});
  if(!upstream.ok){
   const status=upstream.status===404?404:upstream.status===409?409:upstream.status===413?413:upstream.status===415?415:upstream.status===422?422:upstream.status===503?503:502;
   return json({error:upstream.status===404?"Media asset or output not found.":upstream.status===409?"Media output is not ready.":"OMNI Media service could not complete the request."},status);
  }
  if(outputMatch&&outputMatch[2]){
   if(env.MEDIA_ARCHIVE){
    const status=await getMediaArchiveStatus(env,ownerId,outputMatch[1]);
    if(status==="local_only")console.warn("OMNI archive object missing; falling back to local media",outputMatch[1]);
   }
   return new Response(upstream.body,{status:200,headers:{"Content-Type":"video/mp4","Content-Disposition":'attachment; filename="omni-final.mp4"',"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
  }
  if(path==="/api/media/assemble"&&method==="POST"){
   const result=await upstream.json() as {output?:MediaOutputMetadata};
   if(!result.output||typeof result.output!=="object")return json({error:"OMNI Media service returned invalid assembly metadata."},502);
   try{
    const archiveStatus=await archiveMediaOutput(env,ownerId,result.output);
    return json({output:{...result.output,archive_status:archiveStatus}},upstream.status);
   }catch(error){
    console.error("OMNI MP4 archival failed",error);
    return json({error:"The MP4 was assembled but durable archival failed. Retry the same assembly request; the existing render will be reused.",code:"MEDIA_ARCHIVE_FAILED",output_id:result.output.id},503);
   }
  }
  if(outputMatch&&!outputMatch[2]){
   const result=await upstream.json() as {output?:MediaOutputMetadata};
   if(!result.output||typeof result.output!=="object")return json({error:"OMNI Media service returned invalid output metadata."},502);
   const archiveStatus=await getMediaArchiveStatus(env,ownerId,outputMatch[1]);
   return json({output:{...result.output,archive_status:archiveStatus}},upstream.status);
  }
  return new Response(upstream.body,{status:upstream.status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
 }catch(error){
  console.error("OMNI media request failed",error);
  return json({error:"OMNI Media service is unreachable."},502);
 }
}

async function handle(request:Request,env:Env):Promise<Response>{
 const url=new URL(request.url),path=url.pathname;
 if(path==="/api/health"&&request.method==="GET")return json({status:"ok",service:"omni-flash-12",timestamp:new Date().toISOString()});
 if(path==="/api/ai/health"&&request.method==="GET")return json({status:env.OMNI_INFERENCE_URL&&env.OMNI_INFERENCE_TOKEN?"configured":"setup_required",model:"omni-core"});
 if(path==="/api/ai/chat"&&request.method==="POST")return handleAi(request,env);
 if(!path.startsWith("/api/"))return env.ASSETS.fetch(request);
 if(path==="/api/videos"&&request.method==="POST")return handleVideo(request,env);
 if(path.startsWith("/api/videos/"))return handleVideo(request,env);
 if(path.startsWith("/api/media/")){
  const capability=request.headers.get("X-OMNI-Video-Token")||"";
  if(!/^[a-f0-9]{64}$/.test(capability))return json({error:"A valid private media access token is required."},401);
  return handleMedia(request,env,await videoOwnerId(capability));
 }
 const user=await authenticate(request,env);if(!user)return json({error:"Authentication required"},401);
 await ensureProfile(env,user);

 if(path==="/api/flows"&&request.method==="GET"){
  const rows=await env.DB.prepare("SELECT id,name,description,version,created_at,updated_at FROM workflows WHERE owner_uid=? ORDER BY updated_at DESC").bind(user.uid).all();
  return json({workflows:rows.results});
 }
 if(path==="/api/flows"&&request.method==="POST"){
  const body=await request.json().catch(()=>null) as {name?:unknown;description?:unknown;definition?:unknown}|null;
  if(!body||typeof body.name!=="string"||!body.name.trim()||body.name.trim().length>100||typeof body.description!=="string"||body.description.length>1000||!body.definition||typeof body.definition!=="object"||Array.isArray(body.definition))return json({error:"A workflow name, description, and JSON definition are required."},400);
  const serialized=JSON.stringify(body.definition);
  if(serialized.length>65536)return json({error:"Workflow definition exceeds 64 KB."},413);
  const definition=body.definition as {nodes?:unknown;edges?:unknown};
  if(!Array.isArray(definition.nodes)||definition.nodes.length<1||definition.nodes.length>40||!Array.isArray(definition.edges)||definition.edges.length>80)return json({error:"A workflow needs 1–40 nodes and no more than 80 edges."},400);
  const allowed=new Set(["llm.generate","video.generate","media.inspect","media.assemble","output.publish"]),nodeIds=new Set<string>();
  for(const node of definition.nodes){
   if(!node||typeof node!=="object")return json({error:"Invalid workflow node."},400);
   const n=node as {id?:unknown;type?:unknown;config?:unknown};
   if(typeof n.id!=="string"||! /^[a-zA-Z0-9_-]{1,64}$/.test(n.id)||nodeIds.has(n.id)||typeof n.type!=="string"||!allowed.has(n.type))return json({error:"Workflow nodes need unique IDs and an allowed node type."},400);
   if(n.config!==undefined&&(!n.config||typeof n.config!=="object"||Array.isArray(n.config)))return json({error:"Node config must be a JSON object."},400);
   nodeIds.add(n.id);
  }
  for(const edge of definition.edges){
   if(!edge||typeof edge!=="object")return json({error:"Invalid workflow edge."},400);
   const e=edge as {from?:unknown;to?:unknown};
   if(typeof e.from!=="string"||typeof e.to!=="string"||!nodeIds.has(e.from)||!nodeIds.has(e.to)||e.from===e.to)return json({error:"Workflow edges must connect two different existing nodes."},400);
  }
  if(!orderFlow(definition.nodes as FlowNode[],definition.edges as FlowEdge[]))return json({error:"Workflow graph contains a cycle or invalid dependency."},400);
  const flowId=id();
  await env.DB.prepare("INSERT INTO workflows(id,owner_uid,name,description,definition_json) VALUES(?,?,?,?,?)").bind(flowId,user.uid,body.name.trim(),body.description,serialized).run();
  return json({workflow:{id:flowId,name:body.name.trim(),description:body.description,definition:body.definition,version:1}},201);
 }
 const videoContentMatch=path.match(/^\/api\/flows\/([0-9a-f-]+)\/executions\/([0-9a-f-]+)\/nodes\/([a-zA-Z0-9_-]{1,64})\/content$/i);
 if(videoContentMatch&&request.method==="GET"){
  const [,workflowId,executionId,nodeId]=videoContentMatch;
  const owned=await env.DB.prepare("SELECT 1 FROM workflow_executions e JOIN workflows w ON w.id=e.workflow_id AND w.owner_uid=e.owner_uid WHERE e.id=? AND e.workflow_id=? AND e.owner_uid=?").bind(executionId,workflowId,user.uid).first();
  if(!owned)return json({error:"Execution not found"},404);
  const node=await env.DB.prepare("SELECT status,output_json FROM workflow_node_runs WHERE execution_id=? AND node_id=?").bind(executionId,nodeId).first<{status:string;output_json:string|null}>();
  if(!node||node.status!=="succeeded"||!node.output_json)return json({error:"Video output is not ready"},409);
  let output:{video_job_id?:unknown;media_output_id?:unknown};
  try{output=JSON.parse(node.output_json) as {video_job_id?:unknown;media_output_id?:unknown};}catch{return json({error:"Media output metadata is invalid"},500);}
  if(typeof output.media_output_id==="string"){
   const archived=await getArchivedMediaResponse(env,user.uid,output.media_output_id);
   if(archived)return archived;
  }
  const videoBase=env.OMNI_VIDEO_URL?.replace(/\/+$/,"");
  if(!videoBase||!env.OMNI_VIDEO_TOKEN||!videoBase.startsWith("https://"))return json({error:"Private OMNI Media service is not configured"},503);
  let mediaTarget:string;
  if(typeof output.media_output_id==="string"&&output.media_output_id){
   mediaTarget=videoBase+"/v1/media/outputs/"+encodeURIComponent(output.media_output_id)+"/content";
  }else if(typeof output.video_job_id==="string"&&output.video_job_id){
   mediaTarget=videoBase+"/v1/videos/"+encodeURIComponent(output.video_job_id)+"/content";
  }else return json({error:"Media output metadata is invalid"},500);
  try{
   const upstream=await fetch(mediaTarget,{
    headers:{"Authorization":"Bearer "+env.OMNI_VIDEO_TOKEN,"X-OMNI-User-ID":user.uid}
   });
   if(!upstream.ok)return json({error:upstream.status===409?"Video output is not ready":"Video output could not be retrieved"},upstream.status===404?404:upstream.status===409?409:502);
   return new Response(upstream.body,{status:200,headers:{
    "Content-Type":"video/mp4",
    "Content-Disposition":'attachment; filename="omni-workflow-video.mp4"',
    "Cache-Control":"private, no-store",
    "X-Content-Type-Options":"nosniff"
   }});
  }catch(error){console.error("OMNI workflow video download failed",error);return json({error:"Video service is unreachable"},502);}
 }
 const flowMatch=path.match(/^\/api\/flows\/([0-9a-f-]+)(?:\/(executions|run)(?:\/([0-9a-f-]+))?(?:\/(cancel))?)?$/i);
 if(flowMatch){
  const flowId=flowMatch[1],sub=flowMatch[2]||null,executionId=flowMatch[3]||null;
  const flow=await env.DB.prepare("SELECT id,name,description,definition_json,version,created_at,updated_at FROM workflows WHERE id=? AND owner_uid=?").bind(flowId,user.uid).first<{id:string;name:string;description:string;definition_json:string;version:number;created_at:string;updated_at:string}>();
  if(!flow)return json({error:"Workflow not found"},404);
  if(!sub&&request.method==="GET")return json({workflow:{id:flow.id,name:flow.name,description:flow.description,definition:JSON.parse(flow.definition_json),version:flow.version,created_at:flow.created_at,updated_at:flow.updated_at}});
  if(!sub&&request.method==="DELETE"){await env.DB.prepare("DELETE FROM workflows WHERE id=? AND owner_uid=?").bind(flowId,user.uid).run();return json({deleted:true});}
  if(sub==="executions"&&request.method==="GET"&&!executionId){
   const rows=await env.DB.prepare("SELECT id,status,error_code,error_message,started_at,finished_at,created_at FROM workflow_executions WHERE workflow_id=? AND owner_uid=? ORDER BY created_at DESC LIMIT 50").bind(flowId,user.uid).all();
   return json({executions:rows.results});
  }
  if(sub==="executions"&&request.method==="GET"&&executionId){
   const execution=await env.DB.prepare("SELECT id,status,input_json,output_json,error_code,error_message,started_at,finished_at,created_at FROM workflow_executions WHERE id=? AND workflow_id=? AND owner_uid=?").bind(executionId,flowId,user.uid).first<{id:string;status:string;input_json:string;output_json:string|null;error_code:string|null;error_message:string|null;started_at:string|null;finished_at:string|null;created_at:string}>();
   if(!execution)return json({error:"Execution not found"},404);
   const nodes=await env.DB.prepare("SELECT node_id,status,input_json,output_json,error_message,started_at,finished_at FROM workflow_node_runs WHERE execution_id=? ORDER BY started_at ASC").bind(executionId).all();
   return json({execution:{...execution,input:JSON.parse(execution.input_json),outputs:execution.output_json?JSON.parse(execution.output_json):null},nodes:nodes.results.map((node:any)=>({...node,input:JSON.parse(node.input_json),output:node.output_json?JSON.parse(node.output_json):null}))});
  }
  if(sub==="executions"&&executionId&&flowMatch[4]==="cancel"&&request.method==="POST"){
   const result=await env.DB.prepare("UPDATE workflow_executions SET status=CASE WHEN status='queued' THEN 'cancelled' ELSE status END,cancel_requested=CASE WHEN status='running' THEN 1 ELSE cancel_requested END,finished_at=CASE WHEN status='queued' THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE finished_at END WHERE id=? AND workflow_id=? AND owner_uid=? AND status IN ('queued','running')").bind(executionId,flowId,user.uid).run();
   if(!result.meta.changes)return json({error:"Execution not found or already finished."},404);
   const execution=await env.DB.prepare("SELECT id,status,cancel_requested FROM workflow_executions WHERE id=? AND owner_uid=?").bind(executionId,user.uid).first();
   return json({execution,cancellation:"requested"});
  }
  if(sub==="run"&&request.method==="POST"){
   const body=await request.json().catch(()=>null) as {input?:unknown}|null;
   const input=body?.input??{};
   if(!input||typeof input!=="object"||Array.isArray(input)||JSON.stringify(input).length>16000)return json({error:"Execution input must be a JSON object up to 16 KB."},400);
   const definition=JSON.parse(flow.definition_json) as {nodes:FlowNode[];edges:FlowEdge[]};
   if(!Array.isArray(definition.nodes)||definition.nodes.length>10||!Array.isArray(definition.edges))return json({error:"This executor currently accepts up to 10 nodes."},400);
   const ordered=orderFlow(definition.nodes,definition.edges);
   if(!ordered)return json({error:"Workflow graph contains a cycle or invalid dependency."},400);
   const unsupported=ordered.find(node=>!["llm.generate","video.generate","media.inspect","media.assemble"].includes(node.type));
   if(unsupported)return json({error:"This executor supports LLM, video generation, media inspection, and media assembly nodes.",code:"NODE_SERVICE_UNAVAILABLE",node_id:unsupported.id,node_type:unsupported.type},503);
   const invalidPrompt=ordered.some(node=>{
    if(node.type==="llm.generate")return typeof node.config?.prompt!=="string"||!(node.config.prompt as string).trim()||(node.config.prompt as string).length>12000;
    if(node.type==="video.generate"){
     const hasPrompt=typeof node.config?.prompt==="string"&&(node.config.prompt as string).trim().length>0&&(node.config.prompt as string).length<=12000;
     const hasScriptReference=typeof node.config?.prompt_from_node==="string"&&Number.isInteger(node.config?.scene_index);
     return !hasPrompt&&!hasScriptReference;
    }
    return false;
   });
   if(invalidPrompt)return json({error:"Every generation node needs a valid prompt or an AI-script scene reference."},400);
   if(ordered.some(node=>node.type==="llm.generate")&&(!env.OMNI_INFERENCE_URL||!env.OMNI_INFERENCE_TOKEN))return json({error:"OMNI self-hosted inference is not configured. No workflow was queued.",code:"INFERENCE_NOT_CONFIGURED"},503);
   if(ordered.some(node=>["video.generate","media.inspect","media.assemble"].includes(node.type))&&(!env.OMNI_VIDEO_URL?.startsWith("https://")||!env.OMNI_VIDEO_TOKEN))return json({error:"Private OMNI Video GPU service is not configured. No workflow was queued.",code:"VIDEO_NOT_CONFIGURED"},503);
   const ip=request.headers.get("CF-Connecting-IP")||user.uid;
   const allowance=await env.AI_RATE_LIMITER.limit({key:"flow:"+ip});
   if(!allowance.success)return json({error:"Workflow execution limit reached. Try again in one minute."},429);
   const executionId=id();
   await env.DB.prepare("INSERT INTO workflow_executions(id,workflow_id,owner_uid,status,input_json,node_index,outputs_json,attempt_count,max_attempts,next_attempt_at) VALUES(?,?,?,'queued',?,0,'{}',0,3,strftime('%Y-%m-%dT%H:%M:%fZ','now'))").bind(executionId,flowId,user.uid,JSON.stringify(input)).run();
   return json({execution:{id:executionId,status:"queued",poll_url:"/api/flows/"+flowId+"/executions/"+executionId}},202);
  }
 }
 if(path==="/api/workspaces"&&request.method==="GET"){
  const rows=await env.DB.prepare("SELECT w.id,w.name,w.description,w.owner_uid FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id WHERE m.user_uid=? ORDER BY w.created_at DESC").bind(user.uid).all();
  return json({workspaces:rows.results});
 }
 if(path==="/api/workspaces"&&request.method==="POST"){
  const body=await request.json().catch(()=>null) as {name?:unknown;description?:unknown}|null;
  const description=body?.description??"";
  if(!body||typeof body.name!=="string"||!body.name.trim()||body.name.trim().length>80||typeof description!=="string"||description.length>500)return json({error:"Workspace name (1–80 characters) and description (up to 500 characters) are required."},400);
  const wid=id();
  await env.DB.batch([
   env.DB.prepare("INSERT INTO workspaces(id,name,description,owner_uid) VALUES(?,?,?,?)").bind(wid,body.name.trim(),description.trim(),user.uid),
   env.DB.prepare("INSERT INTO workspace_members(workspace_id,user_uid,role) VALUES(?,?,'owner')").bind(wid,user.uid)
  ]);
  return json({workspace:{id:wid,name:body.name.trim(),description:String(body.description??"").trim(),owner_uid:user.uid}},201);
 }
 const match=path.match(/^\/api\/workspaces\/([0-9a-f-]+)(?:\/tasks(?:\/([0-9a-f-]+))?)?$/i);
 if(match){
  const workspaceId=match[1],taskId=match[2]||null;
  const member=await env.DB.prepare("SELECT 1 FROM workspace_members WHERE workspace_id=? AND user_uid=?").bind(workspaceId,user.uid).first();
  if(!member)return json({error:"Workspace not found"},404);
  if(!taskId&&request.method==="GET"){
   const rows=await env.DB.prepare("SELECT id,title,details,status FROM tasks WHERE workspace_id=? ORDER BY created_at DESC").bind(workspaceId).all();
   return json({tasks:rows.results});
  }
  if(!taskId&&request.method==="POST"){
   const body=await request.json().catch(()=>null) as {title?:unknown}|null;
   if(!body||typeof body.title!=="string"||!body.title.trim()||body.title.trim().length>160)return json({error:"Task title must be 1–160 characters."},400);
   const task={id:id(),title:body.title.trim(),details:"",status:"open" as const};
   await env.DB.prepare("INSERT INTO tasks(id,workspace_id,created_by,title) VALUES(?,?,?,?)").bind(task.id,workspaceId,user.uid,task.title).run();
   return json({task},201);
  }
  if(taskId&&request.method==="PATCH"){
   const body=await request.json().catch(()=>null) as {status?:unknown}|null;
   if(!body||!["open","in_progress","done"].includes(String(body.status)))return json({error:"Invalid task status"},400);
   const result=await env.DB.prepare("UPDATE tasks SET status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND workspace_id=?").bind(body.status,taskId,workspaceId).run();
   if(!result.meta.changes)return json({error:"Task not found"},404);
   const task=await env.DB.prepare("SELECT id,title,details,status FROM tasks WHERE id=? AND workspace_id=?").bind(taskId,workspaceId).first();
   return json({task});
  }
 }
 return json({error:"Not found"},404);
}
export default {async fetch(request:Request,env:Env):Promise<Response>{try{return await handle(request,env);}catch(error){console.error("OMNI request failed",error);return json({error:"Internal server error"},500);}},async scheduled(_controller:ScheduledController,env:Env,ctx:ExecutionContext){ctx.waitUntil(processWorkflowQueue(env).catch(error=>console.error("OMNI workflow queue tick failed",error)));}};
