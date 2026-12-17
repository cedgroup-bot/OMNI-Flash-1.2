import { createRemoteJWKSet, jwtVerify } from "jose";
interface Env { DB:D1Database; ASSETS:Fetcher; FIREBASE_PROJECT_ID?:string; OMNI_INFERENCE_URL?:string; OMNI_INFERENCE_TOKEN?:string; AI_RATE_LIMITER:RateLimit }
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
async function handle(request:Request,env:Env):Promise<Response>{
 const url=new URL(request.url),path=url.pathname;
 if(path==="/api/health"&&request.method==="GET")return json({status:"ok",service:"omni-flash-12",timestamp:new Date().toISOString()});
 if(path==="/api/ai/health"&&request.method==="GET")return json({status:env.OMNI_INFERENCE_URL&&env.OMNI_INFERENCE_TOKEN?"configured":"setup_required",model:"omni-core"});
 if(path==="/api/ai/chat"&&request.method==="POST")return handleAi(request,env);
 if(!path.startsWith("/api/"))return env.ASSETS.fetch(request);
 const user=await authenticate(request,env);if(!user)return json({error:"Authentication required"},401);
 await ensureProfile(env,user);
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
export default {async fetch(request:Request,env:Env):Promise<Response>{try{return await handle(request,env);}catch(error){console.error("OMNI request failed",error);return json({error:"Internal server error"},500);}}};
