import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronRight, Folder, FolderGit2, Pencil, Plus, Server, Trash2, X } from "lucide-react";
import type { RemoteGitHostInfo, RemoteHostInput } from "../shared/contracts";
import { api } from "./api";

export function Dialog({ title, close, children }: { title: string; close(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const el = ref.current!; el.showModal(); return () => el.close(); }, []);
  return <dialog ref={ref} aria-label={title} className="ssh-dialog" onCancel={e => { e.preventDefault(); close(); }}>
    <header><h2>{title}</h2><button aria-label="关闭弹窗" onClick={close}><X size={16}/></button></header>{children}
  </dialog>;
}

export function RemoteHostManager({ hosts, close, changed }: { hosts: RemoteGitHostInfo[]; close(): void; changed(host?: RemoteGitHostInfo, removed?: string): void }) {
  const management = useQuery({ queryKey: ["remote-git", "admin"], queryFn: api.remoteManagement, retry: false });
  const admin = management.data?.canManage;
  const [editing, setEditing] = useState<RemoteGitHostInfo | "new">();
  const [remove, setRemove] = useState<string>();
  const deletion = useMutation({ mutationFn: api.remoteDeleteHost, onSuccess: (_, id) => { changed(undefined, id); setRemove(undefined); } });
  const test = useMutation({ mutationFn: api.remoteHostTest });
  return <Dialog title="管理 SSH 主机" close={close}>
    {management.error && <p role="alert">{management.error.message}</p>}
    {admin === false && <>
      <p>当前为只读访问，请在中心服务本机登录后管理主机。</p>
      <p className="ssh-manual-note">也可以直接在中心服务上编辑 <code>~/.code-workspace/remote-git.json</code>（或 <code>REMOTE_GIT_CONFIG</code> 指定的文件），保存后重启服务：</p>
      <pre className="ssh-config-example">{`{
  "hosts": [
    {
      "id": "dev-01",
      "name": "开发机 01",
      "sshHost": "dev-01",
      "rootPath": "/srv/projects",
      "defaultPath": "/srv/projects"
    }
  ]
}`}</pre>
      <p className="ssh-manual-note">如果要从远程浏览器使用此表单，请在中心服务设置 <code>REMOTE_GIT_ALLOW_REMOTE_MANAGEMENT=true</code> 后重启，并仅在可信网络中开启。</p>
    </>}
    {editing ? <HostForm host={editing === "new" ? undefined : editing} cancel={() => setEditing(undefined)} saved={changed}/> : <>
      <p>主机配置保存在中心服务。远端只需要 SSH 和 Git，无需预先指定仓库。</p>
      {admin && <button className="ssh-cta" onClick={() => setEditing("new")}><Plus size={15}/>添加主机（手动填写或导入 SSH Config）</button>}
      {!hosts.length && <p>尚未添加 SSH 主机。</p>}
      {hosts.map(host => <div className="ssh-host-item" key={host.id}>
        <div className="ssh-line"><Server size={18}/><div className="ssh-grow"><strong>{host.name}</strong><small>{host.forcedCommand ? "只读守卫协议 · 服务端管理" : "普通 SSH · 客户端只读"}</small><small>{host.sshHost} · {host.rootPath || "未指定目录"}</small></div>
          <button disabled={test.isPending} onClick={() => test.mutate(host.id)}>测试连接</button>
          {admin && !host.forcedCommand && <><button aria-label={`编辑 ${host.name}`} onClick={() => setEditing(host)}><Pencil size={14}/></button><button aria-label={`删除 ${host.name}`} onClick={() => setRemove(host.id)}><Trash2 size={14}/></button></>}
        </div>
        {test.variables === host.id && <p role="status">{test.isPending ? "连接中…" : test.error?.message ?? `连接成功 · ${test.data?.git}`}</p>}
        {remove === host.id && <div className="ssh-line"><span>仅移除主机配置，不删除远端文件。</span><button onClick={() => setRemove(undefined)}>取消</button><button disabled={deletion.isPending} onClick={() => deletion.mutate(host.id)}>确认删除</button></div>}
      </div>)}
      {deletion.error && <p role="alert">{deletion.error.message}</p>}
    </>}
  </Dialog>;
}

function HostForm({ host, saved, cancel }: { host?: RemoteGitHostInfo; saved(host: RemoteGitHostInfo): void; cancel(): void }) {
  const aliases = useQuery({ queryKey: ["remote-git", "aliases"], queryFn: api.remoteAliases, retry: false });
  const [form, setForm] = useState<RemoteHostInput>({ name: host?.name ?? "", sshHost: host?.sshHost ?? "", user: host?.user, port: host?.port, rootPath: host?.rootPath ?? "", defaultPath: host?.defaultPath ?? "" });
  const save = useMutation({ mutationFn: () => api.remoteSaveHost(form, host?.id), onSuccess: saved });
  const probe = useMutation({ mutationFn: api.remoteProbe, onSuccess: result => setForm(f => ({ ...f, rootPath: f.rootPath || result.home })) });
  const update = (fields: Partial<RemoteHostInput>) => { probe.reset(); save.reset(); setForm(f => ({ ...f, ...fields })); };
  return <form className="ssh-fields" onSubmit={e => { e.preventDefault(); save.mutate(); }}>
    <fieldset disabled={probe.isPending || save.isPending}>
      <label>从 SSH Config 导入<select value="" onChange={e => update({ sshHost: e.target.value, user: undefined, port: undefined, rootPath: "", defaultPath: "" })}><option disabled value="">选择中心服务的 SSH 别名…</option>{aliases.data?.map(alias => <option key={alias}>{alias}</option>)}</select></label>
      {aliases.error && <small>{aliases.error.message}，可手动输入。</small>}
      <label>SSH 别名或主机地址 <small>不使用 SSH Config 时直接填写主机地址即可</small><input required value={form.sshHost} placeholder="dev-server" onChange={e => update({ sshHost: e.target.value })}/></label>
      <label>显示名称<input value={form.name} placeholder="默认使用 SSH 别名" onChange={e => update({ name: e.target.value })}/></label>
      <div className="ssh-line"><label>用户名（可选）<input placeholder="沿用 SSH 配置" value={form.user ?? ""} onChange={e => update({ user: e.target.value || undefined })}/></label><label>端口（可选）<input placeholder="沿用 SSH 配置" type="number" min="1" max="65535" value={form.port ?? ""} onChange={e => update({ port: e.target.value ? Number(e.target.value) : undefined })}/></label></div>
      <div className="ssh-line"><button type="button" disabled={!form.sshHost} onClick={() => probe.mutate(form)}>{probe.isPending ? "连接中…" : "测试连接"}</button>{probe.data && <small role="status">连接成功 · {probe.data.git}</small>}</div>
      <label>授权根目录<input required value={form.rootPath} onChange={e => update({ rootPath: e.target.value })} placeholder="如 /srv/projects"/></label>
      <small>登录用户可读取此目录下的文件，请尽量限定到项目目录。不会修改 SSH Config 或上传私钥。</small>
      <label>默认工作目录（可选）<input value={form.defaultPath} onChange={e => update({ defaultPath: e.target.value })} placeholder="留空使用根目录"/></label>
      {(probe.error || save.error) && <p role="alert">{(probe.error ?? save.error)?.message}</p>}
      <footer><button type="button" onClick={cancel}>返回</button><button className="ssh-cta" type="submit">保存主机</button></footer>
    </fieldset>
  </form>;
}

export const childPath = (path: string, name: string) => `${path.replace(/\/$/, "")}/${name}`;
export function DirectoryPicker({ host, initial, close, select }: { host: RemoteGitHostInfo; initial: string; close(): void; select(path: string): void }) {
  const [path, setPath] = useState(initial || host.defaultPath || host.rootPath || "");
  const data = useQuery({ queryKey: ["remote-git", "browse", host.id, path], queryFn: () => api.remoteBrowse(host.id, path), retry: false });
  const root = data.data?.root ?? host.rootPath ?? "/";
  const parts = path.slice(root.length).split("/").filter(Boolean);
  return <Dialog title="选择远程目录" close={close}>
    <p>{host.name} · 可选择包含多个 Git 仓库的父目录</p>
    <nav className="ssh-crumbs"><button onClick={() => setPath(root)}>{root}</button>{parts.map((name, i) => <button key={i} onClick={() => setPath(childPath(root, parts.slice(0,i+1).join("/")))}><ChevronRight size={13}/>{name}</button>)}</nav>
    <div className="ssh-folders">
      {path !== root && <button onClick={() => setPath(parts.length > 1 ? childPath(root, parts.slice(0,-1).join("/")) : root)}>..　返回上一级</button>}
      {data.isLoading && <p>正在读取目录…</p>}{data.error && <p role="alert">{data.error.message}</p>}
      {data.data?.entries.map(entry => <button key={entry.name} onClick={() => setPath(childPath(path, entry.name))}>{entry.repository ? <FolderGit2 size={17}/> : <Folder size={17}/>}{entry.name}{entry.repository && <small>Git 仓库</small>}</button>)}
      {data.data?.entries.length === 0 && <p>没有下级目录，可选择当前目录。</p>}
      {data.data?.truncated && <p>目录项超过限制，可通过输入路径直接打开。</p>}
    </div>
    <footer><button onClick={close}>取消</button><button className="ssh-cta" disabled={!data.data} onClick={() => select(data.data!.path)}>选择此目录</button></footer>
  </Dialog>;
}
