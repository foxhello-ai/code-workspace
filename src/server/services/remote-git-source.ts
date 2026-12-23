import { readRemoteFile, remoteGitCommonPath, remotePath } from "./remote-files.js";
import { createHash } from "node:crypto";
import type { GitRepositoryGroup, GitRepositoryInfo, GitWorktree, RemoteGitHostInfo, RemoteGitTargetInfo, WorkspaceInfo } from "../../shared/contracts.js";
import { AppError } from "../errors.js";
import { SshGitRunner, type GitCommandRunner, type SshGitHost } from "../infrastructure/git-runner.js";
import type { GitRepositorySource } from "./git-source.js";

export interface RemoteGitRepositoryConfig {
  id?: string;
  name?: string;
  path: string;
}

export interface RemoteGitHostConfig extends SshGitHost {
  name?: string;
  defaultPath?: string;
  repositories: RemoteGitRepositoryConfig[];
}

export interface RemoteGitConfig { hosts: RemoteGitHostConfig[] }

export function remoteTargetId(hostId: string, repositoryPath: string) {
  return createHash("sha256").update(`${hostId}:${repositoryPath}`).digest("hex").slice(0, 16);
}

export function publicRemoteHosts(config: RemoteGitConfig): RemoteGitHostInfo[] {
  return config.hosts.map(host => ({
    id: host.id,
    name: host.name ?? host.id,
    sshHost: host.sshHost,
    forcedCommand: host.forcedCommand,
    user: host.user,
    port: host.port,
    rootPath: host.rootPath ?? host.repositories[0]?.path,
    defaultPath: host.defaultPath ?? host.rootPath ?? host.repositories[0]?.path,
    repositories: host.repositories.map(repo => ({ id: remoteTargetId(host.id, repo.path), hostId: host.id, name: repo.name ?? repo.path.split(/[\\/]/).at(-1) ?? repo.path, path: repo.path }))
  }));
}

export function targetInfo(host: RemoteGitHostConfig, repository: RemoteGitRepositoryConfig): RemoteGitTargetInfo {
  return { id: remoteTargetId(host.id, repository.path), hostId: host.id, name: repository.name ?? repository.path.split(/[\\/]/).at(-1) ?? repository.path, path: repository.path };
}

function stableWorktreeId(hostId: string, path: string) {
  return createHash("sha256").update(`${hostId}:${path}`).digest("hex").slice(0, 16);
}

export class RemoteGitSource implements GitRepositorySource {
  private repository!: GitRepositoryInfo;
  private info!: WorkspaceInfo;
  private groups: GitRepositoryGroup[] = [];
  private initialized: Promise<void> | null = null;

  constructor(private host: RemoteGitHostConfig, private target: RemoteGitRepositoryConfig) {
    // Legacy repository-only profiles must not implicitly authorize all sibling directories.
    this.host = { ...host, rootPath: remotePath(host.rootPath ?? target.path) };
  }

  private runner(path = this.target.path): SshGitRunner {
    if (this.host.rootPath) path = remotePath(path, this.host.rootPath);
    return new SshGitRunner(this.host, path, Date.now() + 30_000);
  }

  private async ensureMetadata() {
    if (!this.initialized) this.initialized = this.loadMetadata();
    await this.initialized;
  }

  async initialize() {
    await this.ensureMetadata();
  }

  private async loadMetadata() {
    const runner = this.runner();
    const [rootText, branchText, headText, commonText] = await Promise.all([
      runner.text(["rev-parse", "--show-toplevel"]),
      runner.text(["symbolic-ref", "--short", "-q", "HEAD"], { allowFailure: true }),
      runner.text(["rev-parse", "--verify", "HEAD"], { allowFailure: true }),
      runner.text(["rev-parse", "--path-format=absolute", "--git-common-dir"])
    ]);
    const repositoryRoot = rootText.replace(/\n$/, "") || this.target.path;
    if (this.host.rootPath && repositoryRoot !== remotePath(this.target.path, remotePath(this.host.rootPath))) {
      throw new AppError(403, "REMOTE_REPOSITORY_MOVED", "远程 Git 根目录已变化，请重新选择真实目录");
    }
    const commonDir = commonText.replace(/\n$/, "");
    if (this.host.rootPath) {
      try { remoteGitCommonPath(commonDir, remotePath(this.host.rootPath)); }
      catch { throw new AppError(403, "REMOTE_GIT_COMMON_DIR_DENIED", "远程 Git common directory 超出授权根目录"); }
    }
    const branch = branchText.trim() || null;
    const head = headText.trim() || null;
    const id = targetInfo(this.host, this.target).id;
    this.repository = {
      id,
      repositoryGroupId: stableWorktreeId(this.host.id, commonDir),
      worktreeId: stableWorktreeId(this.host.id, repositoryRoot),
      commonDir,
      name: this.target.name ?? repositoryRoot.split(/[\\/]/).at(-1) ?? repositoryRoot,
      workspacePath: "",
      repositoryRoot,
      source: "ssh",
      hostId: this.host.id,
      remotePath: this.target.path,
      branch,
      head,
      detached: !branch && Boolean(head),
      current: true,
      discoveryDepth: 0
    };
    this.info = {
      id: createHash("sha256").update(`ssh:${this.host.id}:${this.target.path}`).digest("hex").slice(0, 16),
      name: this.repository.name,
      rootPath: this.target.path,
      openedAt: new Date().toISOString(),
      git: this.repository,
      repositories: [this.repository],
      repositoryDiscovery: { depth: 0, maxDirs: 1, timedOut: false, truncated: false, checkedDirs: 1 }
    };
  }

  get() { return { info: this.info }; }

  getRepository(repositoryId?: string) {
    if (repositoryId && repositoryId !== this.repository.id) throw new AppError(404, "GIT_REPOSITORY_NOT_FOUND", "远程 Git 目标不存在");
    return { context: this, repository: this.repository, runner: this.runner(this.repository.repositoryRoot) as GitCommandRunner };
  }

  getGroup(groupId?: string) {
    const group = this.groups.find(item => !groupId || item.repositoryGroupId === groupId);
    if (!group) throw new AppError(404, "GIT_GROUP_NOT_FOUND", "远程共享仓库不存在");
    return { group, repository: this.repository, runner: this.runner(this.repository.repositoryRoot) as GitCommandRunner };
  }

  async refreshGroups() {
    await this.ensureMetadata();
    const raw = await this.runner(this.repository.repositoryRoot).text(["worktree", "list", "--porcelain", "-z"]);
    const records: Array<Record<string, string>> = [];
    let record: Record<string, string> = {};
    for (const field of raw.split("\0")) {
      if (!field) { if (record.worktree) records.push(record); record = {}; continue; }
      const index = field.indexOf(" ");
      record[index < 0 ? field : field.slice(0, index)] = index < 0 ? "" : field.slice(index + 1);
    }
    if (record.worktree) records.push(record);
    const worktrees: GitWorktree[] = records.map((item, index) => {
      const path = item.worktree;
      const bare = "bare" in item;
      const head = item.HEAD && !/^0+$/.test(item.HEAD) ? item.HEAD : null;
      let outsideRoot = false;
      if (this.host.rootPath) {
        try { remotePath(path, this.host.rootPath); }
        catch { outsideRoot = true; }
      }
      return {
        outsideRoot,
        remoteTargetId: this.repository.id,
        worktreeId: stableWorktreeId(this.host.id, path),
        repositoryGroupId: this.repository.repositoryGroupId,
        repositoryId: path === this.repository.repositoryRoot || path === this.target.path ? this.repository.id : undefined,
        path,
        head,
        branch: item.branch?.replace(/^refs\/heads\//, "") ?? null,
        main: bare ? null : index === 0,
        current: path === this.repository.repositoryRoot || path === this.target.path,
        inWorkspace: false,
        missing: Boolean(item.prunable),
        bare,
        locked: "locked" in item ? item.locked || "已锁定" : undefined,
        prunable: "prunable" in item ? item.prunable || "登记已失效" : undefined
      };
    });
    const group: GitRepositoryGroup = { repositoryGroupId: this.repository.repositoryGroupId, commonDir: this.repository.commonDir, name: this.repository.name, worktrees, truncated: false };
    this.groups = [group];
    this.info = { ...this.info, repositoryGroups: this.groups };
    return this.groups;
  }

  async refreshGitInfo() {
    await this.ensureMetadata();
    const runner = this.runner(this.repository.repositoryRoot);
    const branch = (await runner.text(["symbolic-ref", "--short", "-q", "HEAD"], { allowFailure: true })).trim() || null;
    const head = (await runner.text(["rev-parse", "--verify", "HEAD"], { allowFailure: true })).trim() || null;
    this.repository = { ...this.repository, branch, head, detached: !branch && Boolean(head) };
    this.info = { ...this.info, git: this.repository, repositories: [this.repository] };
    return this.info;
  }

  readWorktreeFile(path: string) {
    const root = this.repository.repositoryRoot;
    return readRemoteFile(this.host, this.host.rootPath ?? root, remotePath(`${root}/${path}`, root));
  }

  runnerForWorktree(worktree: GitWorktree) { return this.runner(worktree.path); }
}

export function resolveRemoteTarget(config: RemoteGitConfig, targetId: string) {
  for (const host of config.hosts) for (const repository of host.repositories) if (targetInfo(host, repository).id === targetId) return { host, repository };
  throw new AppError(404, "REMOTE_GIT_TARGET_NOT_FOUND", "SSH 远程 Git 目标不存在");
}
