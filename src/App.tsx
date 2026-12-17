import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { ArrowUpRight, Check, CheckCircle2, ChevronDown, Circle, Clock3, Command, Folder, FolderPlus, LayoutDashboard, ListTodo, Plus, Search, Sparkles, Target, Trash2, X, Zap } from "lucide-react";

type Status = "todo" | "doing" | "done";
type Workspace = { id: string; name: string; description: string; createdAt: string };
type Task = { id: string; workspaceId: string; title: string; status: Status; priority: "low" | "medium" | "high"; dueDate: string; createdAt: string };
type Store = { workspaces: Workspace[]; tasks: Task[] };
type Page = "overview" | "tasks" | "workspaces" | "video";
type VideoJob = { id:string; status:string; progress:number; access_token:string };
type SceneScript = { title?:string; scenes:Array<{visual_prompt:string}> };
type FinalMedia = { id:string; content_url:string; duration_seconds:number; size_bytes:number; scene_count:number; archive_status?:"archived"|"not_configured"|"local_only" };
const KEY = "omni-flash-local-v1";
const initial: Store = { workspaces: [{ id: "personal", name: "My workspace", description: "A fresh space for your ideas and priorities.", createdAt: new Date().toISOString() }], tasks: [] };
const uid = () => crypto.randomUUID();
function readStore(): Store {
  try { const value = localStorage.getItem(KEY); if (!value) return initial; const data = JSON.parse(value) as Store; return Array.isArray(data.workspaces) && Array.isArray(data.tasks) ? data : initial; }
  catch { return initial; }
}
const dateLabel = (value: string) => value ? new Date(value + "T00:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "No date";
const overdue = (task: Task) => !!task.dueDate && task.status !== "done" && task.dueDate < new Date().toISOString().slice(0, 10);

export default function App() {
  const [store, setStore] = useState<Store>(readStore);
  const [page, setPage] = useState<Page>("overview");
  const [activeId, setActiveId] = useState(() => readStore().workspaces[0]?.id ?? "");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | Status>("all");
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const [workspaceName, setWorkspaceName] = useState("");
  const [workspaceDescription, setWorkspaceDescription] = useState("");
  const [taskTitle, setTaskTitle] = useState("");
  const [priority, setPriority] = useState<Task["priority"]>("medium");
  const [dueDate, setDueDate] = useState("");
  const [toast, setToast] = useState("");
  const [videoPrompt,setVideoPrompt]=useState("");
  const [videoBusy,setVideoBusy]=useState(false);
  const [videoError,setVideoError]=useState("");
  const [videoJob,setVideoJob]=useState<VideoJob|null>(()=>{try{return JSON.parse(localStorage.getItem("omni-video-job-v1")||"null") as VideoJob|null;}catch{return null;}});
  const [videoDownloading,setVideoDownloading]=useState(false);
  const [sceneScript,setSceneScript]=useState<SceneScript|null>(()=>{try{return JSON.parse(localStorage.getItem("omni-scene-script-v1")||"null") as SceneScript|null;}catch{return null;}});
  const [sceneScriptBusy,setSceneScriptBusy]=useState(false);
  const [sceneJobs,setSceneJobs]=useState<VideoJob[]>(()=>{try{return JSON.parse(localStorage.getItem("omni-scene-jobs-v1")||"[]") as VideoJob[];}catch{return [];}});
  const [sceneBatchId,setSceneBatchId]=useState(()=>localStorage.getItem("omni-scene-batch-v1")||"");
  const [sceneAccessToken,setSceneAccessToken]=useState(()=>localStorage.getItem("omni-media-capability-v1")||"");
  const [sceneBusy,setSceneBusy]=useState(false);
  const [mediaBusy,setMediaBusy]=useState(false);
  const [mediaError,setMediaError]=useState("");
  const [audioAssetId,setAudioAssetId]=useState(()=>localStorage.getItem("omni-audio-asset-v1")||"");
  const [finalMedia,setFinalMedia]=useState<FinalMedia|null>(()=>{try{return JSON.parse(localStorage.getItem("omni-final-media-v1")||"null") as FinalMedia|null;}catch{return null;}});

  useEffect(()=>{if(videoJob)localStorage.setItem("omni-video-job-v1",JSON.stringify(videoJob));else localStorage.removeItem("omni-video-job-v1");},[videoJob]);
  useEffect(()=>{localStorage.setItem("omni-scene-jobs-v1",JSON.stringify(sceneJobs));},[sceneJobs]);
  useEffect(()=>{if(sceneBatchId)localStorage.setItem("omni-scene-batch-v1",sceneBatchId);else localStorage.removeItem("omni-scene-batch-v1");},[sceneBatchId]);
  useEffect(()=>{if(sceneAccessToken)localStorage.setItem("omni-media-capability-v1",sceneAccessToken);else localStorage.removeItem("omni-media-capability-v1");},[sceneAccessToken]);
  useEffect(()=>{if(sceneScript)localStorage.setItem("omni-scene-script-v1",JSON.stringify(sceneScript));else localStorage.removeItem("omni-scene-script-v1");},[sceneScript]);
  useEffect(()=>{if(audioAssetId)localStorage.setItem("omni-audio-asset-v1",audioAssetId);else localStorage.removeItem("omni-audio-asset-v1");},[audioAssetId]);
  useEffect(()=>{if(finalMedia)localStorage.setItem("omni-final-media-v1",JSON.stringify(finalMedia));else localStorage.removeItem("omni-final-media-v1");},[finalMedia]);
  useEffect(()=>{
    const running=sceneJobs.filter(job=>["queued","running"].includes(job.status));
    if(!running.length)return;
    let stopped=false;
    const poll=async()=>{const updates=await Promise.all(running.map(async job=>{try{const response=await fetch("/api/videos/"+encodeURIComponent(job.id),{headers:{"X-OMNI-Video-Token":job.access_token}});const data=await response.json();if(!response.ok)throw new Error(data.error||"Scene status check failed.");return {id:job.id,data};}catch(error){if(!stopped)setMediaError(error instanceof Error?error.message:"Scene status check failed.");return null;}}));if(stopped)return;setSceneJobs(current=>current.map(job=>{const update=updates.find(item=>item?.id===job.id);return update?{...job,...update.data}:job;}));};
    void poll();const timer=window.setInterval(poll,5000);return()=>{stopped=true;window.clearInterval(timer);};
  },[sceneJobs.map(job=>job.id+":"+job.status).join("|")]);

  useEffect(()=>{
    if(!videoJob||!["queued","running"].includes(videoJob.status))return;
    let stopped=false;
    const poll=async()=>{try{const response=await fetch("/api/videos/"+encodeURIComponent(videoJob.id),{headers:{"X-OMNI-Video-Token":videoJob.access_token}});const data=await response.json();if(!response.ok)throw new Error(data.error||"Could not check video status.");if(!stopped)setVideoJob(current=>current?.id===videoJob.id?{...current,...data}:current);}catch(error){if(!stopped)setVideoError(error instanceof Error?error.message:"Video status check failed.");}};
    void poll();const timer=window.setInterval(poll,5000);return()=>{stopped=true;window.clearInterval(timer);};
  },[videoJob?.id,videoJob?.access_token,videoJob?.status]);

  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(store)); }, [store]);
  useEffect(() => { if (!store.workspaces.some(w => w.id === activeId)) setActiveId(store.workspaces[0]?.id ?? ""); }, [store.workspaces, activeId]);
  const active = store.workspaces.find(w => w.id === activeId) ?? null;
  const activeTasks = useMemo(() => store.tasks.filter(t => t.workspaceId === activeId), [store.tasks, activeId]);
  const visibleTasks = useMemo(() => activeTasks.filter(t => (filter === "all" || t.status === filter) && t.title.toLowerCase().includes(query.toLowerCase())).sort((a,b) => b.createdAt.localeCompare(a.createdAt)), [activeTasks, filter, query]);
  const openCount = store.tasks.filter(t => t.status !== "done").length;
  const doneCount = store.tasks.filter(t => t.status === "done").length;
  const overdueCount = store.tasks.filter(overdue).length;
  const recent = [...store.tasks].sort((a,b) => b.createdAt.localeCompare(a.createdAt)).slice(0,5);
  function notify(message: string) { setToast(message); window.setTimeout(() => setToast(""), 2400); }
  function addWorkspace(e: FormEvent) {
    e.preventDefault(); if (!workspaceName.trim()) return;
    const item = { id: uid(), name: workspaceName.trim(), description: workspaceDescription.trim(), createdAt: new Date().toISOString() };
    setStore(s => ({ ...s, workspaces: [...s.workspaces, item] })); setActiveId(item.id); setWorkspaceName(""); setWorkspaceDescription(""); setWorkspaceOpen(false); setPage("workspaces"); notify("Workspace created");
  }
  function addTask(e: FormEvent) {
    e.preventDefault(); if (!taskTitle.trim() || !activeId) return;
    const item: Task = { id: uid(), workspaceId: activeId, title: taskTitle.trim(), status: "todo", priority, dueDate, createdAt: new Date().toISOString() };
    setStore(s => ({ ...s, tasks: [item, ...s.tasks] })); setTaskTitle(""); setPriority("medium"); setDueDate(""); setTaskOpen(false); notify("Task added");
  }
  function updateStatus(task: Task, status: Status) { setStore(s => ({ ...s, tasks: s.tasks.map(t => t.id === task.id ? { ...t, status } : t) })); }
  function deleteTask(task: Task) { setStore(s => ({ ...s, tasks: s.tasks.filter(t => t.id !== task.id) })); notify("Task deleted"); }
  function deleteWorkspace(w: Workspace) {
    if (!window.confirm('Delete "' + w.name + '" and all its tasks? This cannot be undone.')) return;
    setStore(s => ({ workspaces: s.workspaces.filter(x => x.id !== w.id), tasks: s.tasks.filter(t => t.workspaceId !== w.id) })); notify("Workspace deleted");
  }
  const heading = page === "overview" ? "Overview" : page === "tasks" ? "Tasks" : page === "video" ? "Video Studio" : "Workspaces";
  async function createVideo(e:FormEvent){
    e.preventDefault();if(videoPrompt.trim().length<8)return;
    setVideoBusy(true);setVideoError("");
    try{const response=await fetch("/api/videos",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({prompt:videoPrompt.trim()})});const data=await response.json();if(!response.ok)throw new Error(data.error||"Video generation could not be started.");setVideoJob({id:data.id,status:data.status,progress:data.progress,access_token:data.access_token});setVideoPrompt("");}
    catch(error){setVideoError(error instanceof Error?error.message:"Could not start video generation.");}
    finally{setVideoBusy(false);}
  }
  async function createSceneScript(){
    if(videoPrompt.trim().length<8)return;
    setSceneScriptBusy(true);setMediaError("");
    try{
      const response=await fetch("/api/ai/chat",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({messages:[
        {role:"system",content:'You are the OMNI video pre-production engine. Return only valid JSON, with no markdown or commentary. Shape: {"title":string,"scenes":[{"visual_prompt":string}]}. Create 1 to 4 visually distinct, chronologically ordered scenes. Each visual_prompt must be a production-ready text-to-video prompt describing subject, action, camera, environment, and lighting. Keep each prompt under 1200 characters.'},
        {role:"user",content:"Create a short cinematic video plan from this idea: "+videoPrompt.trim()}
      ],max_tokens:900,temperature:0.5})});
      const data=await response.json();if(!response.ok)throw new Error(data.error||"OMNI script generation failed.");
      const content=data.choices?.[0]?.message?.content;if(typeof content!=="string")throw new Error("OMNI returned no scene script.");
      let raw=content.trim();
      if(raw.startsWith("```json"))raw=raw.slice(7);else if(raw.startsWith("```"))raw=raw.slice(3);
      if(raw.endsWith("```"))raw=raw.slice(0,-3);
      raw=raw.trim();
      const parsed=JSON.parse(raw) as SceneScript;
      if(!Array.isArray(parsed.scenes)||parsed.scenes.length<1||parsed.scenes.length>4||parsed.scenes.some(scene=>typeof scene.visual_prompt!=="string"||scene.visual_prompt.trim().length<8||scene.visual_prompt.length>1200))throw new Error("The AI script must contain 1–4 valid scene prompts.");
      setSceneScript(parsed);setSceneJobs([]);setSceneBatchId(crypto.randomUUID());setSceneAccessToken("");setAudioAssetId("");setFinalMedia(null);
    }catch(error){setMediaError(error instanceof Error?error.message:"Could not create the AI scene script.");}
    finally{setSceneScriptBusy(false);}
  }
  async function generateSceneJobs(){
    if(!sceneScript||sceneBusy)return;
    setSceneBusy(true);setMediaError("");setFinalMedia(null);
    let capability=sceneAccessToken||sceneJobs[0]?.access_token||videoJob?.access_token||Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,"0")).join("");
    setSceneAccessToken(capability);
    const batchId=sceneBatchId||crypto.randomUUID();
    setSceneBatchId(batchId);
    try{
      for(let index=sceneJobs.length;index<sceneScript.scenes.length;index++){
        const scene=sceneScript.scenes[index];
        const headers:Record<string,string>={"Content-Type":"application/json","X-OMNI-Video-Token":capability,"Idempotency-Key":"omni-studio:"+batchId+":"+index};
        const response=await fetch("/api/videos",{method:"POST",headers,body:JSON.stringify({prompt:scene.visual_prompt})});
        const data=await response.json();if(!response.ok)throw new Error(data.error||"A scene could not be queued.");
        capability=data.access_token||capability;
        if(!capability)throw new Error("OMNI did not return a private media access token.");
        const job:VideoJob={id:data.id,status:data.status,progress:data.progress||0,access_token:capability};
        setSceneJobs(current=>[...current,job]);
      }
    }catch(error){setMediaError(error instanceof Error?error.message:"Scene generation could not be completed.");}
    finally{setSceneBusy(false);}
  }
  async function uploadNarration(file?:File){
    if(!file)return;
    const capability=sceneAccessToken||sceneJobs[0]?.access_token||videoJob?.access_token;
    if(!capability){setMediaError("Generate at least one scene first to create your private media workspace.");return;}
    setMediaBusy(true);setMediaError("");
    try{
      const lowerName=file.name.toLowerCase();
      const mediaType=file.type|| (lowerName.endsWith(".mp3")?"audio/mpeg":lowerName.endsWith(".wav")?"audio/wav":lowerName.endsWith(".m4a")?"audio/mp4":lowerName.endsWith(".aac")?"audio/aac":lowerName.endsWith(".ogg")?"audio/ogg":lowerName.endsWith(".flac")?"audio/flac":"");
      if(!mediaType)throw new Error("Choose an MP3, WAV, M4A, AAC, OGG or FLAC audio file.");
      const response=await fetch("/api/media/assets",{method:"POST",headers:{"Content-Type":mediaType,"X-OMNI-Asset-Name":file.name,"X-OMNI-Video-Token":capability},body:file});
      const data=await response.json();if(!response.ok)throw new Error(data.error||"Narration upload failed.");
      setAudioAssetId(data.id);
    }catch(error){setMediaError(error instanceof Error?error.message:"Narration upload failed.");}
    finally{setMediaBusy(false);}
  }
  async function assembleFinalMedia(){
    const capability=sceneAccessToken||sceneJobs[0]?.access_token;
    if(!capability||!sceneJobs.length||sceneJobs.some(job=>job.status!=="succeeded"))return;
    setMediaBusy(true);setMediaError("");
    try{
      const response=await fetch("/api/media/assemble",{method:"POST",headers:{"Content-Type":"application/json","X-OMNI-Video-Token":capability},body:JSON.stringify({
        scenes:sceneJobs.map(job=>({video_job_id:job.id})),
        idempotency_key:"studio:"+sceneJobs[0].id+":"+sceneJobs.length+":"+audioAssetId.slice(0,16),
        ...(audioAssetId?{audio_asset_id:audioAssetId}:{}),
        width:1280,height:720,fps:30,transition:"fade",transition_seconds:0.5
      })});
      const data=await response.json();if(!response.ok)throw new Error(data.error||"FFmpeg assembly failed.");
      setFinalMedia(data.output as FinalMedia);
    }catch(error){setMediaError(error instanceof Error?error.message:"Final MP4 assembly failed.");}
    finally{setMediaBusy(false);}
  }
  async function downloadFinalMedia(){
    const capability=sceneAccessToken||sceneJobs[0]?.access_token;
    if(!finalMedia||!capability)return;
    setMediaBusy(true);setMediaError("");
    try{
      const response=await fetch("/api/media/outputs/"+encodeURIComponent(finalMedia.id)+"/content",{headers:{"X-OMNI-Video-Token":capability}});
      if(!response.ok)throw new Error("The assembled MP4 is not available.");
      const blob=await response.blob();const url=URL.createObjectURL(blob);const link=document.createElement("a");link.href=url;link.download="omni-final-"+finalMedia.id+".mp4";document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);
    }catch(error){setMediaError(error instanceof Error?error.message:"Final MP4 download failed.");}
    finally{setMediaBusy(false);}
  }
  async function downloadVideo(){
    if(!videoJob)return;setVideoDownloading(true);setVideoError("");
    try{const response=await fetch("/api/videos/"+encodeURIComponent(videoJob.id)+"/content",{headers:{"X-OMNI-Video-Token":videoJob.access_token}});if(!response.ok){const data=await response.json().catch(()=>({}));throw new Error(data.error||"Video is not ready to download.");}const blob=await response.blob();const url=URL.createObjectURL(blob);const link=document.createElement("a");link.href=url;link.download="omni-video-"+videoJob.id+".mp4";document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);}
    catch(error){setVideoError(error instanceof Error?error.message:"Video download failed.");}
    finally{setVideoDownloading(false);}
  }

  return <div className="app-shell">
    <aside className="sidebar">
      <a className="brand" href="#" onClick={e => { e.preventDefault(); setPage("overview"); }}><span className="brand-icon"><Command size={20}/></span><span>OMNI <b>FLASH</b></span><small>1.2</small></a>
      <div className="side-caption">MENU</div>
      <nav className="nav-list">
        <button className={page === "overview" ? "nav-link active" : "nav-link"} onClick={() => setPage("overview")}><LayoutDashboard size={17}/> Overview</button>
        <button className={page === "tasks" ? "nav-link active" : "nav-link"} onClick={() => setPage("tasks")}><ListTodo size={17}/> My tasks <span className="nav-count">{openCount}</span></button>
        <button className={page === "workspaces" ? "nav-link active" : "nav-link"} onClick={() => setPage("workspaces")}><Folder size={17}/> Workspaces</button>
        <button className={page === "video" ? "nav-link active" : "nav-link"} onClick={() => setPage("video")}><Zap size={17}/> Video Studio</button>
      </nav>
      <div className="side-caption space-caption">YOUR WORKSPACES <button title="Add workspace" onClick={() => setWorkspaceOpen(true)}><Plus size={15}/></button></div>
      <div className="workspace-nav">{store.workspaces.map(w => <button key={w.id} className={activeId === w.id ? "space-link selected" : "space-link"} onClick={() => { setActiveId(w.id); setPage("tasks"); }}><span className="space-dot"/><span>{w.name}</span></button>)}</div>
      <div className="sidebar-bottom"><div className="local-note"><span className="local-dot"/><span><b>Private on this device</b><small>Saved in this browser only.</small></span></div><div className="sidebar-version">OMNI FLASH <span>VERSION 1.2</span></div></div>
    </aside>
    <main className="main-area">
      <header className="topbar"><div className="breadcrumb">Workspace <span>/</span> {heading}</div><div className="topbar-actions"><div className="saved-indicator"><span/> Saved locally</div><button className="top-add" onClick={() => setTaskOpen(true)}><Plus size={16}/> New task</button></div></header>
      {page === "overview" && <div className="page-content">
        <section className="hero"><div className="hero-copy"><div className="eyebrow"><Sparkles size={13}/> YOUR PERSONAL COMMAND CENTER</div><h1>Make room for<br/><em>great things.</em></h1><p>One clear place to organize your work, focus your energy, and keep moving.</p><div className="hero-actions"><button className="button-primary" onClick={() => setTaskOpen(true)}><Plus size={16}/> Add a task</button><button className="button-ghost" onClick={() => setWorkspaceOpen(true)}>Create workspace <ArrowUpRight size={15}/></button></div></div><div className="hero-art"><div className="orbit orbit-one"/><div className="orbit orbit-two"/><div className="hero-orb"><Zap size={36}/></div><div className="floating-card float-top"><span className="float-check"><Check size={12}/></span> Stay in flow</div><div className="floating-card float-bottom"><Target size={15}/> One step at a time</div></div></section>
        <div className="section-heading"><div><span className="eyebrow">AT A GLANCE</span><h2>Your progress</h2></div><span className="muted-note">A snapshot of all your workspaces</span></div>
        <section className="stats-grid">
          <article className="stat-card"><div className="stat-top"><span className="stat-icon mint"><ListTodo size={17}/></span><span className="stat-trend">ALL WORKSPACES</span></div><strong>{openCount}</strong><span className="stat-label">Tasks to do</span><div className="stat-foot"><i className="tiny-dot amber"/> Keep your momentum</div></article>
          <article className="stat-card"><div className="stat-top"><span className="stat-icon violet"><CheckCircle2 size={17}/></span><span className="stat-trend">COMPLETED</span></div><strong>{doneCount}</strong><span className="stat-label">Tasks finished</span><div className="stat-foot"><i className="tiny-dot green"/> Every step counts</div></article>
          <article className="stat-card"><div className="stat-top"><span className="stat-icon blue"><Folder size={17}/></span><span className="stat-trend">ORGANIZATION</span></div><strong>{store.workspaces.length}</strong><span className="stat-label">Workspaces</span><div className="stat-foot"><i className="tiny-dot blue-dot"/> Your projects, together</div></article>
          <article className="stat-card"><div className="stat-top"><span className="stat-icon coral"><Clock3 size={17}/></span><span className="stat-trend">NEEDS ATTENTION</span></div><strong>{overdueCount}</strong><span className="stat-label">Overdue tasks</span><div className="stat-foot"><i className="tiny-dot coral-dot"/> Review your deadlines</div></article>
        </section>
        <section className="lower-grid"><article className="surface"><div className="panel-heading"><div><span className="eyebrow">KEEP IT MOVING</span><h3>Recent tasks</h3></div><button className="subtle-link" onClick={() => setPage("tasks")}>View all <ArrowUpRight size={14}/></button></div>
          {recent.length ? <div className="task-list">{recent.map(t => <TaskRow key={t.id} task={t} workspace={store.workspaces.find(w => w.id === t.workspaceId)?.name ?? "Workspace"} onStatus={updateStatus} onDelete={deleteTask}/>)}</div> : <EmptyState icon={<CheckCircle2 size={25}/>} title="A fresh start." detail="Add a task and your progress will show up here." action="Create your first task" onAction={() => setTaskOpen(true)}/>}</article>
          <article className="surface"><div className="panel-heading"><div><span className="eyebrow">STAY ORGANIZED</span><h3>Your workspaces</h3></div><button className="round-add" title="Create workspace" onClick={() => setWorkspaceOpen(true)}><Plus size={17}/></button></div>
          {store.workspaces.length ? <div className="space-cards">{store.workspaces.slice(0,4).map(w => <button className="space-card" key={w.id} onClick={() => { setActiveId(w.id); setPage("tasks"); }}><span className="space-card-icon"><Folder size={17}/></span><span className="space-card-text"><b>{w.name}</b><small>{store.tasks.filter(t => t.workspaceId === w.id && t.status !== "done").length} active tasks</small></span><ArrowUpRight size={15}/></button>)}</div> : <EmptyState icon={<Folder size={24}/>} title="No workspaces yet" detail="Create one to organize your projects." action="Create workspace" onAction={() => setWorkspaceOpen(true)}/>}</article>
        </section>
      </div>}
      {page === "tasks" && <div className="page-content"><div className="page-title-row"><div><span className="eyebrow">MAKE PROGRESS</span><h1>Tasks <em>that matter.</em></h1><p>Keep track of the next small step.</p></div><button className="button-primary" onClick={() => setTaskOpen(true)}><Plus size={16}/> New task</button></div>
        <div className="task-toolbar"><div className="workspace-select"><Folder size={15}/><select value={activeId} onChange={e => setActiveId(e.target.value)} aria-label="Choose workspace">{store.workspaces.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select><ChevronDown size={14}/></div><div className="search-box"><Search size={15}/><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search tasks..."/></div></div>
        <div className="filter-row">{(["all","todo","doing","done"] as const).map(f => <button key={f} className={filter === f ? "filter-chip chosen" : "filter-chip"} onClick={() => setFilter(f)}>{f === "all" ? "All tasks" : f === "todo" ? "To do" : f === "doing" ? "In progress" : "Completed"} <span>{f === "all" ? activeTasks.length : activeTasks.filter(t => t.status === f).length}</span></button>)}</div>
        <section className="surface task-page-panel">{active ? visibleTasks.length ? <div className="task-list">{visibleTasks.map(t => <TaskRow key={t.id} task={t} workspace={active.name} onStatus={updateStatus} onDelete={deleteTask}/>)}</div> : <EmptyState icon={<ListTodo size={25}/>} title="Nothing on your list." detail={query ? "Try a different search or filter." : "Add a task to get started."} action="Add a task" onAction={() => setTaskOpen(true)}/> : <EmptyState icon={<Folder size={25}/>} title="Create your first workspace" detail="Workspaces keep related tasks together." action="Create workspace" onAction={() => setWorkspaceOpen(true)}/>}</section>
      </div>}
      {page === "workspaces" && <div className="page-content"><div className="page-title-row"><div><span className="eyebrow">YOUR PROJECTS, YOUR SPACE</span><h1>All <em>workspaces.</em></h1><p>Separate your goals into clear, focused spaces.</p></div><button className="button-primary" onClick={() => setWorkspaceOpen(true)}><Plus size={16}/> New workspace</button></div>
        <section className="workspace-grid">{store.workspaces.map(w => { const items = store.tasks.filter(t => t.workspaceId === w.id); const done = items.filter(t => t.status === "done").length; return <article className="workspace-tile" key={w.id}><div className="tile-top"><span className="space-card-icon large"><Folder size={20}/></span><button className="icon-action" title="Delete workspace" onClick={() => deleteWorkspace(w)}><Trash2 size={16}/></button></div><h3>{w.name}</h3><p>{w.description || "A space for your work and ideas."}</p><div className="progress-track"><span style={{width: items.length ? (done / items.length * 100) + "%" : "0%"}}/></div><div className="tile-meta"><span>{done} of {items.length} completed</span><button onClick={() => { setActiveId(w.id); setPage("tasks"); }}>Open workspace <ArrowUpRight size={14}/></button></div></article>; })}<button className="workspace-create-tile" onClick={() => setWorkspaceOpen(true)}><span><Plus size={22}/></span><b>Create a new workspace</b><small>Start with a clean slate</small></button></section>
      </div>}

      {page === "video" && <div className="page-content">
        <div className="page-title-row"><div><span className="eyebrow">SELF-HOSTED GENERATION</span><h1>Video <em>Studio.</em></h1><p>Create a short video using OMNI's private GPU engine. No account or third-party AI key required.</p></div></div>
        <div className="video-studio-grid">
          <form className="surface video-compose" onSubmit={createVideo}>
            <div className="panel-heading"><div><span className="eyebrow">TEXT TO VIDEO</span><h3>Describe your scene</h3></div><span className="video-model-tag">WAN 2.1 · 1.3B</span></div>
            <label className="video-label">Your prompt<textarea value={videoPrompt} onChange={e=>setVideoPrompt(e.target.value)} rows={7} maxLength={4000} minLength={8} placeholder="A cinematic aerial shot of a tropical island at sunrise, turquoise waves rolling toward a quiet beach..." required/></label>
            <div className="video-form-foot"><span>{videoPrompt.length}/4,000 characters</span><button className="button-primary" disabled={videoBusy||videoPrompt.trim().length<8}>{videoBusy?"Starting...":<><Zap size={15}/> Generate video</>}</button></div>
            <p className="video-disclaimer">Initial output target: 480p landscape, approximately 5 seconds. GPU availability and generation time depend on the connected server.</p>
          </form>
          <section className="surface video-job-panel">
            <div className="panel-heading"><div><span className="eyebrow">GENERATION QUEUE</span><h3>Your video job</h3></div><span className="video-live-dot"/></div>
            {videoJob ? <div className="video-job-content"><div className="video-preview-placeholder"><div className="video-preview-icon"><Zap size={28}/></div><b>{videoJob.status==="succeeded"?"Your video is ready":videoJob.status==="failed"?"Generation failed":"Generating your video"}</b><span>{videoJob.status==="succeeded"?"MP4 output is ready to download.":videoJob.status==="failed"?"The GPU engine could not complete this request.":"This page checks job progress automatically."}</span></div><div className="video-progress-row"><span>{videoJob.status.toUpperCase()}</span><b>{videoJob.progress||0}%</b></div><div className="progress-track"><span style={{width:Math.max(0,Math.min(100,videoJob.progress||0))+"%"}}/></div><small className="video-job-id">Job {videoJob.id}</small>{videoJob.status==="succeeded"&&<button className="button-primary video-download" onClick={downloadVideo} disabled={videoDownloading}>{videoDownloading?"Preparing MP4...":"Download MP4"}</button>}{videoJob.status==="failed"&&<button className="button-ghost video-download" onClick={()=>setVideoJob(null)}>Clear failed job</button>}</div>:<div className="video-empty"><div className="video-preview-icon"><Zap size={27}/></div><b>No video generated yet</b><p>Submit a prompt to create your first video.</p></div>}
            {videoError&&<div className="video-error" role="alert">{videoError}</div>}
            <div className="video-privacy-note">No login required. Your private job access token is stored only in this browser. Keep this browser data private to retain access to your job.</div>
          </section>
        </div>
        <section className="surface omni-media-pipeline">
          <div className="panel-heading"><div><span className="eyebrow">OMNI MEDIA ENGINE</span><h3>Prompt → Script → Scenes → Final MP4</h3></div><span className="video-model-tag">FFMPEG + FFPROBE</span></div>
          <p className="muted-note">Use the prompt above to create a structured scene plan with OMNI Core, generate each scene on the private Wan GPU engine, then assemble and validate one MP4.</p>
          <div className="media-actions"><button className="button-primary" type="button" onClick={createSceneScript} disabled={sceneScriptBusy||videoPrompt.trim().length<8}>{sceneScriptBusy?"Writing script...":"Generate AI scene script"}</button></div>
          {sceneScript&&<div className="media-script"><b>{sceneScript.title||"AI scene plan"}</b><ol>{sceneScript.scenes.map((scene,index)=><li key={index}><span>Scene {index+1}</span><p>{scene.visual_prompt}</p></li>)}</ol><button className="button-primary" type="button" onClick={generateSceneJobs} disabled={sceneBusy||!sceneScript.scenes.length||sceneJobs.length>=sceneScript.scenes.length}>{sceneBusy?"Queueing scenes...":sceneJobs.length>=sceneScript.scenes.length?"All scenes queued":sceneJobs.length?"Continue scene generation":"Generate all scenes"}</button></div>}
          {sceneJobs.length>0&&<div className="media-scene-jobs"><b>Scene rendering</b>{sceneJobs.map((job,index)=><div className="media-scene-row" key={job.id}><span>Scene {index+1}</span><b>{job.status}</b><span>{job.progress||0}%</span></div>)}</div>}
          <div className="media-audio-row"><label>Optional narration / music<input type="file" accept="audio/mpeg,audio/wav,audio/mp4,audio/aac,audio/ogg,audio/flac" onChange={event=>void uploadNarration(event.target.files?.[0])} disabled={mediaBusy}/></label>{audioAssetId&&<span className="media-audio-ready">Audio asset ready</span>}</div>
          <div className="media-actions"><button className="button-primary" type="button" onClick={assembleFinalMedia} disabled={mediaBusy||!sceneJobs.length||sceneJobs.some(job=>job.status!=="succeeded")}>{mediaBusy?"Processing...":"Assemble final MP4"}</button>{finalMedia&&<button className="button-ghost" type="button" onClick={downloadFinalMedia} disabled={mediaBusy}>Download final MP4</button>}</div>
          {finalMedia&&<div className="media-final-ready"><b>Final MP4 validated</b><span>{finalMedia.duration_seconds.toFixed(1)} seconds · {finalMedia.scene_count} scenes · {(finalMedia.size_bytes/1024/1024).toFixed(1)} MB</span><span>{finalMedia.archive_status==="archived"?"Durable R2 archive verified":finalMedia.archive_status==="not_configured"?"Local storage only — enable OMNI R2 archive to keep this output beyond GPU-host retention":"Archive status: not yet verified"}</span></div>}
          {mediaError&&<div className="video-error" role="alert">{mediaError}</div>}
        </section>
      </div>}
      <footer className="footer"><span>OMNI FLASH 1.2</span><span>Simple tools. Clear focus. <b>Made for your momentum.</b></span></footer>
    </main>
    {workspaceOpen && <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setWorkspaceOpen(false); }}><form className="modal" onSubmit={addWorkspace}><div className="modal-head"><div><span className="eyebrow">GET ORGANIZED</span><h2>Create a workspace</h2></div><button type="button" className="icon-action" onClick={() => setWorkspaceOpen(false)}><X size={18}/></button></div><label>Workspace name<input autoFocus value={workspaceName} onChange={e => setWorkspaceName(e.target.value)} placeholder="e.g. Personal projects" maxLength={60} required/></label><label>Description <small>OPTIONAL</small><textarea value={workspaceDescription} onChange={e => setWorkspaceDescription(e.target.value)} placeholder="What will you organize here?" rows={3} maxLength={180}/></label><div className="modal-actions"><button type="button" className="button-ghost" onClick={() => setWorkspaceOpen(false)}>Cancel</button><button className="button-primary" disabled={!workspaceName.trim()}><FolderPlus size={16}/> Create workspace</button></div></form></div>}
    {taskOpen && <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setTaskOpen(false); }}><form className="modal" onSubmit={addTask}><div className="modal-head"><div><span className="eyebrow">ONE STEP FORWARD</span><h2>Create a task</h2></div><button type="button" className="icon-action" onClick={() => setTaskOpen(false)}><X size={18}/></button></div><label>What needs to get done?<input autoFocus value={taskTitle} onChange={e => setTaskTitle(e.target.value)} placeholder="Write a clear task..." maxLength={140} required/></label><div className="form-split"><label>Priority<select value={priority} onChange={e => setPriority(e.target.value as Task["priority"])}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></label><label>Due date<input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)}/></label></div><label>Workspace<select value={activeId} onChange={e => setActiveId(e.target.value)} required>{store.workspaces.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label><div className="modal-actions"><button type="button" className="button-ghost" onClick={() => setTaskOpen(false)}>Cancel</button><button className="button-primary" disabled={!taskTitle.trim() || !activeId}><Plus size={16}/> Add task</button></div></form></div>}
    {toast && <div className="toast"><CheckCircle2 size={16}/>{toast}</div>}
  </div>;
}

function TaskRow({ task, workspace, onStatus, onDelete }: { task: Task; workspace: string; onStatus: (task: Task, status: Status) => void; onDelete: (task: Task) => void }) {
  return <div className="task-row"><button className={task.status === "done" ? "task-toggle checked" : "task-toggle"} title="Mark complete" onClick={() => onStatus(task, task.status === "done" ? "todo" : "done")}>{task.status === "done" ? <Check size={13}/> : <Circle size={17}/>}</button><div className="task-main"><b className={task.status === "done" ? "task-completed" : ""}>{task.title}</b><small>{workspace}{task.dueDate ? " · Due " + dateLabel(task.dueDate) : ""}</small></div><span className={"priority priority-" + task.priority}>{task.priority}</span><select className="status-select" value={task.status} onChange={e => onStatus(task, e.target.value as Status)} aria-label="Task status"><option value="todo">To do</option><option value="doing">In progress</option><option value="done">Done</option></select><button className="icon-action delete-task" title="Delete task" onClick={() => onDelete(task)}><Trash2 size={15}/></button></div>;
}
function EmptyState({ icon, title, detail, action, onAction }: { icon: ReactNode; title: string; detail: string; action: string; onAction: () => void }) {
  return <div className="empty-state"><span className="empty-icon">{icon}</span><b>{title}</b><p>{detail}</p><button className="button-ghost" onClick={onAction}>{action} <ArrowUpRight size={14}/></button></div>;
}
