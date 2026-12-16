import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import { ArrowUpRight, Check, CheckCircle2, ChevronDown, Circle, Clock3, Command, Folder, FolderPlus, LayoutDashboard, ListTodo, Plus, Search, Sparkles, Target, Trash2, X, Zap } from "lucide-react";

type Status = "todo" | "doing" | "done";
type Workspace = { id: string; name: string; description: string; createdAt: string };
type Task = { id: string; workspaceId: string; title: string; status: Status; priority: "low" | "medium" | "high"; dueDate: string; createdAt: string };
type Store = { workspaces: Workspace[]; tasks: Task[] };
type Page = "overview" | "tasks" | "workspaces";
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
  const [storageWarning, setStorageWarning] = useState("");

  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(store));
      setStorageWarning("");
    } catch {
      setStorageWarning("Browser storage is unavailable or full. Export a backup before leaving this page.");
    }
  }, [store]);
  useEffect(() => { if (!store.workspaces.some(w => w.id === activeId)) setActiveId(store.workspaces[0]?.id ?? ""); }, [store.workspaces, activeId]);
  const active = store.workspaces.find(w => w.id === activeId) ?? null;
  const activeTasks = useMemo(() => store.tasks.filter(t => t.workspaceId === activeId), [store.tasks, activeId]);
  const visibleTasks = useMemo(() => activeTasks.filter(t => (filter === "all" || t.status === filter) && t.title.toLowerCase().includes(query.toLowerCase())).sort((a,b) => b.createdAt.localeCompare(a.createdAt)), [activeTasks, filter, query]);
  const openCount = store.tasks.filter(t => t.status !== "done").length;
  const doneCount = store.tasks.filter(t => t.status === "done").length;
  const overdueCount = store.tasks.filter(overdue).length;
  const recent = [...store.tasks].sort((a,b) => b.createdAt.localeCompare(a.createdAt)).slice(0,5);

  function notify(message: string) { setToast(message); window.setTimeout(() => setToast(""), 2400); }
  function exportBackup() {
    const payload = { format: "omni-flash-backup", version: 1, exportedAt: new Date().toISOString(), ...store };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "omni-flash-backup-" + new Date().toISOString().slice(0, 10) + ".json";
    link.click();
    URL.revokeObjectURL(url);
    notify("Backup exported");
  }
  async function importBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error("Backup file is larger than 5 MB.");
      const parsed: unknown = JSON.parse(await file.text());
      if (!parsed || typeof parsed !== "object") throw new Error("Invalid backup file.");
      const data = parsed as { format?: unknown; version?: unknown; workspaces?: unknown; tasks?: unknown };
      if (data.format !== "omni-flash-backup" || data.version !== 1 || !Array.isArray(data.workspaces) || !Array.isArray(data.tasks)) throw new Error("This is not a supported OMNI Flash backup.");
      const validWorkspaces = data.workspaces.every((w: any) => w && typeof w.id === "string" && typeof w.name === "string" && typeof w.description === "string" && typeof w.createdAt === "string");
      const validTasks = data.tasks.every((t: any) => t && typeof t.id === "string" && typeof t.workspaceId === "string" && typeof t.title === "string" && ["todo", "doing", "done"].includes(t.status) && ["low", "medium", "high"].includes(t.priority) && typeof t.dueDate === "string" && typeof t.createdAt === "string");
      const workspaces = data.workspaces as Workspace[];\n      const tasks = data.tasks as Task[];\n      if (!validWorkspaces || !validTasks || tasks.some((t) => !workspaces.some((w) => w.id === t.workspaceId))) throw new Error("Backup data failed validation.");
      if (!window.confirm("Replace the current browser data with this backup? Export your current data first if you want to keep it.")) return;
      const next = { workspaces, tasks };
      localStorage.setItem(KEY, JSON.stringify(next));
      setStore(next);
      setActiveId(next.workspaces[0]?.id ?? "");
      setPage("overview");
      notify("Backup restored");
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Could not restore this backup.");
    } finally {
      event.target.value = "";
    }
  }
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
  const heading = page === "overview" ? "Overview" : page === "tasks" ? "Tasks" : "Workspaces";

  return <div className="app-shell">
    <aside className="sidebar">
      <a className="brand" href="#" onClick={e => { e.preventDefault(); setPage("overview"); }}><span className="brand-icon"><Command size={20}/></span><span>OMNI <b>FLASH</b></span><small>1.2</small></a>
      <div className="side-caption">MENU</div>
      <nav className="nav-list">
        <button className={page === "overview" ? "nav-link active" : "nav-link"} onClick={() => setPage("overview")}><LayoutDashboard size={17}/> Overview</button>
        <button className={page === "tasks" ? "nav-link active" : "nav-link"} onClick={() => setPage("tasks")}><ListTodo size={17}/> My tasks <span className="nav-count">{openCount}</span></button>
        <button className={page === "workspaces" ? "nav-link active" : "nav-link"} onClick={() => setPage("workspaces")}><Folder size={17}/> Workspaces</button>
      </nav>
      <div className="side-caption space-caption">YOUR WORKSPACES <button title="Add workspace" onClick={() => setWorkspaceOpen(true)}><Plus size={15}/></button></div>
      <div className="workspace-nav">{store.workspaces.map(w => <button key={w.id} className={activeId === w.id ? "space-link selected" : "space-link"} onClick={() => { setActiveId(w.id); setPage("tasks"); }}><span className="space-dot"/><span>{w.name}</span></button>)}</div>
      <div className="sidebar-bottom"><div className="local-note"><span className="local-dot"/><span><b>Private on this device</b><small>Saved in this browser only.</small></span></div><div className="sidebar-version">OMNI FLASH <span>VERSION 1.2</span></div></div>
    </aside>
    <main className="main-area">{storageWarning && <div role="alert" className="storage-warning">{storageWarning}</div>}
      <header className="topbar"><div className="breadcrumb">Workspace <span>/</span> {heading}</div><div className="topbar-actions"><div className="saved-indicator"><span/> Saved locally</div><button className="button-ghost backup-button" onClick={exportBackup} title="Download a JSON backup">Export</button><label className="button-ghost backup-button import-button">Import<input type="file" accept="application/json,.json" onChange={importBackup} hidden/></label><a className="top-add" href="/studio.html"><Sparkles size={16}/> AI Video Studio</a><button className="top-add" onClick={() => setTaskOpen(true)}><Plus size={16}/> New task</button></div></header>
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
