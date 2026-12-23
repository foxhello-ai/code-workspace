import { useState } from "react";
import { ChevronRight, Cloud, Folder, FolderGit2, GitBranch, GitGraph, Search, Tag } from "lucide-react";
import type { GitWorktree } from "../shared/contracts";

interface Reference { fullName: string; name: string }
const sections = [
  { prefix: "refs/heads/", label: "本地分支", Icon: GitBranch },
  { prefix: "refs/remotes/", label: "远程分支", Icon: Cloud },
  { prefix: "refs/tags/", label: "标签", Icon: Tag }
];

export function GraphNavigation({ refs, worktrees, current, selected, onSelect, onWorktree, error }: {
  refs?: Reference[];
  worktrees: GitWorktree[];
  current?: string | null;
  selected: string;
  onSelect(name: string): void;
  onWorktree(id: string): void;
  error?: string;
}) {
  const [search, setSearch] = useState("");
  const match = (name: string) => name.toLowerCase().includes(search.trim().toLowerCase());
  const branches = new Map(worktrees.filter(w => w.branch).map(w => [w.branch, w]));
  const directories = worktrees.filter(w => match(w.path) || match(w.branch ?? ""));
  return <nav className="graph-nav" aria-label="提交图导航">
    <button className="graph-all" aria-pressed={selected === "all"} onClick={() => onSelect("all")}><GitGraph size={15}/>全部提交</button>
    <label><Search size={14}/><input type="search" aria-label="搜索引用或目录" placeholder="分支、标签或目录" value={search} onChange={e => setSearch(e.target.value)}/></label>
    {error ? <p className="error">{error}</p> : !refs && <small>正在读取引用…</small>}
    {sections.map(({ prefix, label, Icon }) => {
      const items = refs?.filter(r => r.fullName.startsWith(prefix) && match(r.name)) ?? [];
      const local = prefix === "refs/heads/";
      const folders = new Map<string, Reference[]>();
      const roots: Reference[] = [];
      for (const r of items) {
        const slash = r.name.indexOf("/");
        if (slash < 0 || search || items.length < 10) { roots.push(r); continue; }
        const name = r.name.slice(0, slash);
        if (!folders.has(name)) folders.set(name, []);
        folders.get(name)!.push(r);
      }
      function row(r: Reference, offset = 0) {
        const tree = local ? branches.get(r.name) : undefined;
        return <div key={r.fullName} className="graph-ref">
          <button aria-label={r.name} aria-pressed={selected === r.fullName} title={`查看历史：${r.name}`} onClick={() => onSelect(r.fullName)}>
            {local && current === r.name && <i aria-label="当前分支"/>}<span>{r.name.slice(offset)}</span>
          </button>
          {tree && <button className="ref-directory" aria-label={`查看 ${r.name} 的 Worktree`} title={tree.path} onClick={() => onWorktree(tree.worktreeId)}><FolderGit2 size={14}/></button>}
        </div>;
      }
      return <details key={prefix} open={items.length > 0}>
        <summary><ChevronRight/><Icon/>{label}<small>{items.length}</small></summary>
        {roots.map(r => row(r))}
        {[...folders].map(([name, entries]) => <details key={name} className="ref-folder" open={entries.some(r => r.fullName === selected || (local && r.name === current))}>
          <summary><ChevronRight/><Folder/><span>{name}</span><small>{entries.length}</small></summary>
          {entries.map(r => row(r, name.length + 1))}
        </details>)}
      </details>;
    })}
    <details open><summary><ChevronRight/><FolderGit2/>Worktree<small>{directories.length}</small></summary>
      {directories.map(w => <button className="graph-directory" key={w.worktreeId} title={w.path} onClick={() => onWorktree(w.worktreeId)}>
        <span>{w.branch ?? "detached HEAD"}</span><small>{w.path}</small>
      </button>)}
    </details>
  </nav>;
}
