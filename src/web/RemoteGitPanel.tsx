import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Clock3, Files, FolderOpen, LogOut, Server, Settings2, X } from "lucide-react";
import type { RemoteGitHostInfo, RemoteWorkspaceInfo } from "../shared/contracts";
import { api } from "./api";
import { DirectoryPicker, RemoteHostManager } from "./RemoteHostManager";
import { RemoteWorkspace } from "./RemoteWorkspace";

const recentKey = "code-workspace.recent-ssh";
type Recent = { hostId: string; path: string };
function recentPaths(): Recent[] {
  try {
    const values = JSON.parse(localStorage.getItem(recentKey) ?? "[]");
    return values.filter((r: Recent) => typeof r?.hostId === "string" && typeof r?.path === "string").slice(0, 10);
  } catch { return []; }
}

export function RemoteGitPanel({ children, logout, busy }: { children: ReactNode; logout(): void; busy: boolean }) {
  const [remote, setRemote] = useState(false);
  const [space, setSpace] = useState<RemoteWorkspaceInfo>();
  const [dialog, setDialog] = useState<"hosts" | "browse">();
  const [hostId, setHostId] = useState("");
  const [path, setPath] = useState("");
  const [recent, setRecent] = useState(recentPaths);
  const client = useQueryClient();
  const hosts = useQuery({ queryKey: ["remote-git", "hosts"], queryFn: api.remoteHosts, enabled: remote && !space, retry: false });
  const host = hosts.data?.find(h => h.id === hostId);
  function saveRecent(values: Recent[]) {
    setRecent(values);
    try { localStorage.setItem(recentKey, JSON.stringify(values)); } catch { /* browser storage is optional */ }
  }
  const open = useMutation({
    mutationFn: (entry: Recent) => api.remoteOpen(entry.hostId, entry.path),
    onSuccess: data => {
      setSpace(data); setHostId(data.hostId); setPath(data.path);
      saveRecent([{ hostId: data.hostId, path: data.path }, ...recent.filter(r => r.hostId !== data.hostId || r.path !== data.path)].slice(0, 10));
    }
  });
  function choose(item?: RemoteGitHostInfo) {
    setHostId(item?.id ?? ""); setPath(item?.defaultPath ?? item?.rootPath ?? ""); open.reset();
  }
  function changed(item?: RemoteGitHostInfo, removed?: string) {
    client.removeQueries({ queryKey: ["remote-git", "browse"] });
    client.removeQueries({ queryKey: ["git", "remote"] });
    if (removed) saveRecent(recent.filter(r => r.hostId !== removed));
    if (item || removed === hostId) choose(item);
    void hosts.refetch(); if (item) setDialog(undefined);
  }
  if (space) return <RemoteWorkspace key={space.id} space={space} host={host} close={() => {
    void api.remoteClose(space.id).catch(() => {});
    client.removeQueries({ queryKey: ["git", "remote"] });
    setSpace(undefined); open.reset();
  }}/>;
  const history = recent.filter(item => hosts.data?.some(h => h.id === item.hostId));
  return <div className="open-page"><div className="open-card">
    <button className="open-logout" onClick={logout}><LogOut/>退出登录</button>
    <div className="logo">{remote ? <Server/> : <Files/>}</div><h1>Code Workspace</h1>
    <div className="ssh-tabs" role="tablist" aria-label="打开方式">
      <button role="tab" aria-selected={!remote} disabled={open.isPending} onClick={() => setRemote(false)}>本地工作区</button>
      <button role="tab" aria-selected={remote} disabled={busy} onClick={() => setRemote(true)}>SSH 远程工作区</button>
    </div>
    {!remote ? children : <>
      <div className="ssh-line"><label className="ssh-grow" htmlFor="ssh-host">SSH 主机</label><button className="ssh-link" disabled={open.isPending} onClick={() => setDialog("hosts")}><Settings2 size={14}/>管理 SSH 主机</button></div>
      <select id="ssh-host" disabled={open.isPending} value={hostId} onChange={event => choose(hosts.data?.find(h => h.id === event.target.value))}>
        <option value="">{hosts.isLoading ? "正在加载主机…" : hosts.data?.length ? "请选择主机" : "请先添加 SSH 主机"}</option>
        {hosts.data?.map(h => <option key={h.id} value={h.id}>{h.name} · {h.sshHost}</option>)}
      </select>
      <label htmlFor="ssh-directory">工作区目录</label>
      <div className="open-input-row"><input id="ssh-directory" list="ssh-saved-roots" disabled={!host || open.isPending} placeholder="远程绝对路径，如 /srv/projects" value={path} onChange={e => { open.reset(); setPath(e.target.value); }}/>
        <button className="ssh-button" disabled={!host || open.isPending} onClick={() => setDialog("browse")}><FolderOpen size={15}/>浏览目录</button></div>
      <datalist id="ssh-saved-roots">{host?.repositories.map(r => <option key={r.id} value={r.path}/>)}</datalist>
      <small>可打开仓库或其父目录。文件、修改和提交历史仅供查看。</small>
      <button className="primary" disabled={!host || !path || open.isPending} onClick={() => open.mutate({ hostId, path })}>{open.isPending ? "正在发现远程仓库…" : "打开工作区"}</button>
      {(open.error || hosts.error) && <div className="error" role="alert">{(open.error ?? hosts.error)?.message}</div>}
      {history.length > 0 && <section className="recent-workspaces"><h2><Clock3/>最近打开 · SSH</h2>{history.map(item => <div className="recent-workspace" key={`${item.hostId}:${item.path}`}>
        <button className="recent-open" disabled={open.isPending} onClick={() => open.mutate(item)}><Server/><span><strong>{item.path.split("/").at(-1) || "/"}</strong><small>{hosts.data?.find(h => h.id === item.hostId)?.sshHost} · {item.path}</small></span><ArrowRight/></button>
        <button className="recent-remove" title="移除最近记录" onClick={() => saveRecent(recent.filter(r => r !== item))}><X/></button>
      </div>)}</section>}
      {dialog === "hosts" && <RemoteHostManager hosts={hosts.data ?? []} close={() => setDialog(undefined)} changed={changed}/>}
      {dialog === "browse" && host && <DirectoryPicker host={host} initial={path} close={() => setDialog(undefined)} select={value => { setPath(value); open.reset(); setDialog(undefined); }}/>}
    </>}
  </div></div>;
}
