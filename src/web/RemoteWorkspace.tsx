import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, File, Files, Folder, FolderGit2, GitBranch, GitGraph, Layers, RefreshCw, Server, ShieldCheck, X } from "lucide-react";
import type { GitWorktree, RemoteGitHostInfo, RemoteWorkspaceInfo } from "../shared/contracts";
import { api } from "./api";
import CodeEditor from "./CodeEditor";
import { childPath } from "./RemoteHostManager";
import { WorktreePanel } from "./GitPanels";
import { GitWorkspace } from "./GitWorkspace";

type TreeProps = { id: string; path: string; selected?: string; select(path: string): void };
function Tree({ id, path, selected, select }: TreeProps) {
  const [expanded, setExpanded] = useState<string[]>([]);
  const query = useQuery({ queryKey: ["git", "remote", id, "tree", path], queryFn: () => api.remoteTree(id, path), retry: false, staleTime: 30_000 });
  if (query.error) return <p role="alert">{query.error.message}</p>;
  if (!query.data) return <small>正在读取目录…</small>;
  return <div className="ssh-tree">
    {query.data.entries.map(item => {
      const full = childPath(path, item.name), open = expanded.includes(item.name);
      const Icon = item.repository ? FolderGit2 : item.directory ? Folder : File;
      return <div key={item.name}>
        <button title={full} aria-expanded={item.directory ? open : undefined} aria-pressed={selected === full} onClick={() => item.directory ? setExpanded(prev => open ? prev.filter(n => n !== item.name) : [...prev, item.name]) : select(full)}>
          {item.directory ? open ? <ChevronDown/> : <ChevronRight/> : <i/>}<Icon/><span>{item.name}</span>
        </button>
        {open && <Tree id={id} path={full} selected={selected} select={select}/>}
      </div>;
    })}
    {!query.data.entries.length && <small>空目录</small>}{query.data.truncated && <small>仅列出前 2,000 项</small>}
  </div>;
}

function Preview({ id, path }: { id: string; path: string }) {
  const file = useQuery({ queryKey: ["git", "remote", id, "file", path], queryFn: () => api.remoteFile(id, path), retry: false });
  return <section className="ssh-preview" aria-label="远程文件预览"><header><File size={14}/><span title={path}>{path}</span><small>只读</small></header>
    {file.error ? <p role="alert">{file.error.message}</p> : !file.data ? <p>正在读取文件…</p> : file.data.binary ? <p>二进制或非 UTF-8 文件，无法预览。</p> :
      <CodeEditor key={path} path={`ssh-readonly://${id}${path}`} theme="vs-dark" value={file.data.text} options={{ readOnly: true, domReadOnly: true, automaticLayout: true, minimap: { enabled: false }, scrollBeyondLastLine: false }}/>}
  </section>;
}

type View = "worktrees" | "files" | "history" | "changes";
export function RemoteWorkspace({ space, host, close }: { space: RemoteWorkspaceInfo; host?: RemoteGitHostInfo; close(): void }) {
  const client = useQueryClient();
  const [view, setView] = useState<View>("history");
  const [file, setFile] = useState<string>();
  const [targetId, setTarget] = useState(space.targets[0]?.id);
  const [graphSidebar, setGraphSidebar] = useState<HTMLDivElement | null>(null);
  const [focus, setFocus] = useState<GitWorktree>();
  const [worktree, setWorktree] = useState<string>();
  const [worktreeRequest, setWorktreeRequest] = useState(0);
  const [focusRequest, setFocusRequest] = useState(0);
  const target = [...space.targets, ...space.linked].find(t => t.id === targetId);
  // Keep the worktree registry warm while the graph is the primary view. Branch
  // decorations and worktree navigation then behave identically to the local UI.
  const registry = useQuery({ queryKey: ["git", "remote", space.id, "worktrees"], queryFn: () => api.remoteRegistry(space.id), enabled: space.targets.length > 0, staleTime: 15_000, retry: false });
  const worktrees = registry.data?.groups.find(g => g.worktrees.some(w => w.path === target?.path || w.remoteTargetId === targetId))?.worktrees;
  const refresh = useMutation({ mutationFn: async () => {
    const key = ["git", "remote"];
    await client.cancelQueries({ queryKey: key });
    if (view !== "files") {
      const targets = view === "worktrees" ? space.targets : target ? [target] : [];
      await Promise.all(targets.map(t => api.remoteRefresh(t.id)));
    }
    await client.invalidateQueries({ queryKey: key });
  } });
  function git(id: string, tab: "changes" | "history", row?: GitWorktree) {
    setTarget(id); setView(tab); setFocus(row); setFocusRequest(n => n+1);
  }
  function navigate(row: GitWorktree, tab: "changes" | "history") {
    const id = [...space.targets, ...space.linked].find(t => t.path === row.path)?.id ?? row.remoteTargetId;
    if (id) git(id, tab, row);
  }
  function overview(id?: string) {
    setWorktree(id); setWorktreeRequest(n => n+1); setView("worktrees");
  }
  const gitActive = view === "history" || view === "changes";
  return <div className="ssh-space">
    <header className="ssh-top"><Server size={17}/><strong>{host?.sshHost}</strong><span title={space.path}>{space.path}</span><small><ShieldCheck size={14}/>SSH 只读</small>
      <button title="刷新当前视图" aria-label="刷新当前视图" disabled={refresh.isPending} onClick={() => refresh.mutate()}><RefreshCw size={15} className={refresh.isPending ? "loading-spin" : ""}/></button>
      <button onClick={close}><X size={15}/>关闭工作区</button>
    </header>
    <nav className="activitybar" aria-label="远程工作区视图">
        <button className={gitActive ? "active" : ""} aria-pressed={gitActive} onClick={() => setView("history")}><GitGraph/>Git</button>
        <button className={view === "worktrees" ? "active" : ""} aria-pressed={view === "worktrees"} onClick={() => overview()}><Layers/>Worktree</button>
        <button className={view === "files" ? "active" : ""} aria-pressed={view === "files"} onClick={() => setView("files")}><Files/>文件</button>
    </nav>
    <aside className="ssh-side">
      {view === "files" ? <><h3>文件目录</h3><Tree id={space.id} path={space.path} selected={file} select={setFile}/></> : <>
        <details open={space.targets.length <= 5}><summary>Git 仓库 · {space.targets.length}</summary>
        {space.targets.map(t => <button key={t.id} className="ssh-repo" title={t.path} aria-pressed={gitActive && targetId === t.id} onClick={() => git(t.id, "history")}><GitBranch/><span>{t.path === space.path ? t.name : t.path.slice(space.path.length).replace(/^\//, "")}</span></button>)}
        </details>
        {view === "history" && <div ref={setGraphSidebar}/>}
      </>}
    </aside>
    <main className="ssh-main">
      {refresh.error && <p role="alert">{refresh.error.message}</p>}
      {(space.skipped > 0 || space.truncated) && <p className="ssh-warning">{space.skipped > 0 && `跳过 ${space.skipped} 个无法访问的目录。`}{space.truncated && "仓库发现达到数量限制，请缩小目录范围。"}</p>}
      {view === "files" && (file ? <Preview id={space.id} path={file}/> : <p className="panel-empty">从目录树选择文件，查看只读源码。</p>)}
      {space.targets.length === 0 && view !== "files" && <p className="panel-empty">此目录及扫描范围内未发现 Git 仓库。可以浏览文件，或关闭工作区重新选择目录。</p>}
      {space.targets.length > 0 && <div hidden={view !== "worktrees"}><WorktreePanel source="remote" workspaceId={space.id} targetId={space.id} active={view === "worktrees"} focusWorktree={worktree} focusRequest={worktreeRequest}
        refreshing={refresh.isPending} onRefresh={() => refresh.mutate()} remoteChangePaths={space.targets.concat(space.linked).map(t => t.path)} onNavigate={navigate}/></div>}
      {target && <div className="ssh-git" hidden={!gitActive}><GitWorkspace key={target.id} graphSidebar={graphSidebar} worktrees={worktrees} repository={null} source="remote" targetId={target.id} remoteTarget={target} tab={view === "changes" ? "changes" : "history"} active={gitActive} branchPicker={null} onTab={setView}
        historyWorktree={focus && focus.path !== target.path ? focus : undefined} focusHash={focus?.head ?? undefined} focusRequest={focusRequest} onWorktree={overview}/></div>}
    </main>
  </div>;
}
