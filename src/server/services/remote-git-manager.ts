import { randomUUID } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { config } from "../config.js";
import { discoverRemoteRepositories, listRemoteDirectory, readRemoteFile, remotePath } from "./remote-files.js";
import { hostInput, persistHosts, resolveSshProfile, validateSshProfile } from "./remote-hosts.js";
import { readFile } from "node:fs/promises";
import type { RemoteGitHostInfo, RemoteGitTargetInfo, RemoteHostInput, RemoteWorkspaceInfo, WorktreeOverview } from "../../shared/contracts.js";
import { AppError } from "../errors.js";
import { GitService } from "./git-service.js";
import { RepositoryTasks } from "./repository-tasks.js";
import { RemoteGitSource, type RemoteGitConfig, type RemoteGitHostConfig, targetInfo, resolveRemoteTarget, publicRemoteHosts } from "./remote-git-source.js";
import { WorktreeService } from "./worktree-service.js";
import { RemoteQueryCache } from "./remote-query-cache.js";

export class RemoteGitScope {
  readonly cache = new RemoteQueryCache();
  readonly git: GitService;
  readonly worktrees: WorktreeService;

  constructor(readonly source: RemoteGitSource, tasks: RepositoryTasks) {
    this.git = new GitService(source);
    this.worktrees = new WorktreeService(source, this.git, tasks, () => ({ unsavedCount: 0, otherSessionCount: 0 }));
  }

  refresh() {
    this.cache.clear();
    this.git.invalidate();
  }

  overview(registryOnly: boolean, groupId?: string) {
    return this.cache.read(["worktrees", registryOnly, groupId], () => this.worktrees.overview(groupId, registryOnly),
      value => value.groups.every(group => !group.error && !group.remote.error && (registryOnly || group.worktrees.every(w => !w.error || w.missing || w.bare || w.outsideRoot))));
  }

  async worktreeStatus(id: string) {
    // Only use the server's Git registry to resolve a directory, never a client path.
    const registry = await this.overview(true);
    const entry = registry.groups.flatMap(group => group.worktrees).find(w => w.worktreeId === id);
    if (!entry) throw new AppError(404, "WORKTREE_NOT_FOUND", "远程仓库未登记此 Worktree");
    if (entry.error) return entry;
    return this.cache.read(["worktree", id, entry.head, entry.branch], () => this.worktrees.read(entry, true, this.cache), w => !w.error);
  }
}

export async function loadRemoteGitConfig(file: string): Promise<RemoteGitConfig> {
  if (!file) return { hosts: [] };
  try {
    const value = JSON.parse(await readFile(file, "utf8")) as RemoteGitConfig;
    if (!value || !Array.isArray(value.hosts)) throw new Error("hosts must be an array");
    const ids = new Set<string>();
    const hosts = value.hosts.map(host => {
      if (!host || !host.id || typeof host.id !== "string" || ids.has(host.id) || typeof host.sshHost !== "string" || !host.sshHost || /\s/.test(host.sshHost) || host.sshHost.startsWith("-")) throw new Error("SSH 主机名称或 ID 无效、重复");
      ids.add(host.id);
      const rootPath = host.rootPath === undefined ? undefined : remotePath(host.rootPath);
      const defaultPath = host.defaultPath === undefined ? undefined : remotePath(host.defaultPath, rootPath);
      if (host.forcedCommand !== undefined && typeof host.forcedCommand !== "boolean") throw new Error("forcedCommand must be a boolean");
      if (host.forcedCommand && (!rootPath || rootPath === "/")) throw new Error("forcedCommand requires rootPath");
      const repositories = host.repositories ?? [];
      if (!Array.isArray(repositories)) throw new Error("repositories must be an array");
      for (const repo of repositories) remotePath(repo?.path, rootPath);
      const profile = resolveSshProfile(host.sshHost);
      const resolved = {
        ...host,
        hostName: host.hostName ?? profile?.hostName,
        user: host.user ?? profile?.user,
        port: host.port === undefined ? profile?.port : Number(host.port),
        identityFile: host.identityFile ?? profile?.identityFile,
        knownHostsFile: host.knownHostsFile ?? profile?.knownHostsFile,
        rootPath, defaultPath, repositories
      };
      validateSshProfile(host.sshHost, resolved);
      if (resolved.forcedCommand && (!resolved.identityFile || !resolved.user)) throw new Error("守卫主机需要专用 user 和 identityFile");
      return resolved;
    });
    return { hosts };
  } catch (error) {
    throw new AppError(500, "REMOTE_GIT_CONFIG_INVALID", error instanceof Error ? `SSH 远程 Git 配置无效：${error.message}` : "SSH 远程 Git 配置无效");
  }
}

export class RemoteGitManager {
  private workspaces = new Map<string, RemoteWorkspaceInfo>();
  private saving = false;
  private scopes = new Map<string, Promise<RemoteGitScope>>();
  constructor(private config: RemoteGitConfig, private tasks: RepositoryTasks, private file: string) {}

  hosts(): RemoteGitHostInfo[] { return publicRemoteHosts(this.config); }
  targets(): RemoteGitTargetInfo[] { return this.hosts().flatMap(host => host.repositories); }

  host(id: string) {
    const host = this.config.hosts.find(item => item.id === id);
    if (!host) throw new AppError(404, "SSH_HOST_NOT_FOUND", "SSH 主机不存在，请刷新主机列表");
    return host;
  }

  async changeHost(id: string | undefined, input: RemoteHostInput | null) {
    if (this.saving) throw new AppError(409, "SSH_CONFIG_BUSY", "正在保存配置，请重试");
    const previous = id ? this.host(id) : undefined;
    if (previous?.forcedCommand) throw new AppError(403, "SSH_GUARD_MANAGED", "守卫主机只能通过服务端配置管理");
    const item = input === null ? undefined : hostInput(input, previous);
    const hosts = this.config.hosts.filter(host => host !== previous);
    if (item) hosts.splice(previous ? this.config.hosts.indexOf(previous) : hosts.length, 0, item);
    this.saving = true;
    try {
      await persistHosts(this.file, { hosts });
      this.config = { hosts };
      if (id) {
        for (const [key, space] of this.workspaces) if (space.hostId === id) this.workspaces.delete(key);
        this.scopes.clear();
      }
      return this.hosts().find(host => host.id === item?.id) ?? null;
    } finally { this.saving = false; }
  }

  private root(host: RemoteGitHostConfig, path: string) {
    const roots = host.rootPath ? [host.rootPath] : host.repositories.map(repo => repo.path);
    const root = roots.map(value => remotePath(value)).find(base => base === "/" || path === base || path.startsWith(`${base}/`));
    if (!root) throw new AppError(403, "REMOTE_PATH_DENIED", "超出主机授权根目录");
    return root;
  }

  async browse(hostId: string, value: string) {
    const host = this.host(hostId), path = remotePath(value);
    return listRemoteDirectory(host, this.root(host, path), path, true);
  }

  async open(session: string, hostId: string, value: string) {
    const host = this.host(hostId), path = remotePath(value);
    const { groups, skipped, truncated } = await discoverRemoteRepositories(host, this.root(host, path), path);
    if (this.host(hostId) !== host) throw new AppError(409, "SSH_HOST_CHANGED", "SSH 主机配置已更改，请重新打开");
    const space = { id: randomUUID(), hostId, path, skipped, truncated,
      targets: groups.map(([path]) => targetInfo(host, { path })),
      linked: groups.flatMap(paths => paths.slice(1).map(path => targetInfo(host, { path }))) };
    this.close(session);
    if (this.workspaces.size >= 100) this.close(this.workspaces.keys().next().value!);
    this.workspaces.set(session, space);
    return space;
  }

  workspace(session: string, id: string) {
    const space = this.workspaces.get(session);
    if (!space || space.id !== id) throw new AppError(404, "REMOTE_WORKSPACE_CLOSED", "远程工作区已关闭或主机已更改，请重新打开");
    return space;
  }

  close(session: string, id?: string) {
    const space = this.workspaces.get(session);
    if (!space || (id && id !== space.id)) return;
    this.workspaces.delete(session);
    for (const target of [...space.targets, ...space.linked]) this.scopes.delete(target.id);
  }

  async files(session: string, id: string, value: string, content: boolean) {
    const space = this.workspace(session, id), host = this.host(space.hostId);
    const path = remotePath(value, space.path), root = this.root(host, path);
    if (!content) return { ...await listRemoteDirectory(host, root, path, false), root: space.path };
    if (path === space.path) throw new AppError(400, "INVALID_PATH", "请选择文件");
    const buffer = await readRemoteFile(host, root, path);
    const binary = buffer.includes(0) || !isUtf8(buffer);
    return { binary, bytes: buffer.length, text: binary ? "" : buffer.toString("utf8") };
  }

  async registry(session: string, id: string): Promise<WorktreeOverview> {
    const space = this.workspace(session, id);
    const groups: WorktreeOverview["groups"] = [];
    const errors: string[] = [];
    // Limit concurrent metadata probes; one repository may start four SSH processes.
    for (let i = 0; i < space.targets.length; i += 2) {
      this.workspace(session, id);
      const chunk = await Promise.all(space.targets.slice(i, i + 2).map(async target => {
        try { return (await (await this.scope(target.id, session)).overview(true)).groups; }
        catch { errors.push(target.name); return []; }
      }));
      for (const group of chunk.flat()) if (!groups.some(g => g.repositoryGroupId === group.repositoryGroupId)) groups.push(group);
    }
    this.workspace(session, id);
    return { groups, errors, statusBatchSize: Math.max(0, Math.floor(config.gitStatusLimit) || 0) };
  }

  refresh(targetId: string, session: string) {
    this.resolve(targetId, session);
    return this.scopes.get(targetId)?.then(scope => scope.refresh());
  }

  private resolve(targetId: string, session?: string) {
    const space = session && this.workspaces.get(session);
    const target = space && [...space.targets, ...space.linked].find(t => t.id === targetId);
    return target ? { host: this.host(target.hostId), repository: target } : resolveRemoteTarget(this.config, targetId);
  }

  async scope(targetId: string, session?: string): Promise<RemoteGitScope> {
    // Authorize before cache lookup, including when a different session warmed the cache.
    const { host, repository } = this.resolve(targetId, session);
    if (host.rootPath) remotePath(repository.path, remotePath(host.rootPath));
    const existing = this.scopes.get(targetId);
    if (existing) return existing;
    const pending = (async () => {
      const source = new RemoteGitSource(host, repository);
      await source.initialize();
      return new RemoteGitScope(source, this.tasks);
    })();
    this.scopes.set(targetId, pending);
    void pending.catch(() => { if (this.scopes.get(targetId) === pending) this.scopes.delete(targetId); });
    return pending;
  }

  async test(targetId: string, session?: string) {
    const scope = await this.scope(targetId, session);
    const repository = scope.source.get().info.git;
    if (!repository) throw new AppError(503, "REMOTE_GIT_UNAVAILABLE", "远程仓库不可用");
    const status = await scope.git.status(true, repository.id, false);
    return { targetId, connected: true, repository, status };
  }
}
