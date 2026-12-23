import type { RemoteHostInput, RemoteDirectory, RemoteWorkspaceInfo, GitFetchResult, GitHistoryPage, HistoryScope, WorktreeStatus, WorktreeOverview, RemovalPreview, ApiErrorBody, DiffDocument, FileContent, FileTreeEntry, GitBranchInfo, GitCommitDetail, GitCommitSummary, GitGraphCommit, GitRepositoryInfo, GitStatusSnapshot, WorkspaceChangeSummary, WorkspaceInfo, RemoteGitHostInfo, RemoteGitTargetInfo } from "../shared/contracts";

export class ApiClientError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message); }
}

const SESSION_KEY = "code-workspace.session-id";

function createSessionId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // LAN HTTP pages lack randomUUID, but still provide cryptographic random bytes.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function apiSessionId() {
  let value = sessionStorage.getItem(SESSION_KEY);
  if (!value) {
    value = createSessionId();
    sessionStorage.setItem(SESSION_KEY, value);
  }
  return value;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  headers.set("x-code-workspace-session", apiSessionId());
  const response = await fetch(url, { ...init, headers });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const error = body as ApiErrorBody | null;
    const clientError = new ApiClientError(response.status, error?.error.code ?? "REQUEST_FAILED", error?.error.message ?? "请求失败", error?.error.details);
    if (response.status === 401 && !url.startsWith("/api/auth/")) window.dispatchEvent(new Event("code-workspace:auth-required"));
    throw clientError;
  }
  return body.data as T;
}

const sshHosts = "/api/git/remote-hosts";
const sshSpaces = "/api/git/remote-workspaces";
const post = (data: unknown) => ({ method: "POST", body: JSON.stringify(data) });
export const api = {
  remoteManagement: () => request<{ canManage: boolean }>(`${sshHosts}/management`),
  remoteAliases: () => request<string[]>(`${sshHosts}/aliases`),
  remoteSaveHost: (host: RemoteHostInput, id?: string) => request<RemoteGitHostInfo>(id ? `${sshHosts}/${encodeURIComponent(id)}` : sshHosts, { ...post(host), method: id ? "PUT" : "POST" }),
  remoteDeleteHost: (id: string) => request<null>(`${sshHosts}/${encodeURIComponent(id)}`, { method: "DELETE" }),
  remoteProbe: (host: RemoteHostInput) => request<{ home: string; git: string }>(`${sshHosts}/probe`, post(host)),
  remoteHostTest: (id: string) => request<{ home: string; git: string }>(`${sshHosts}/${encodeURIComponent(id)}/test`, { method: "POST" }),
  remoteBrowse: (id: string, path: string) => request<RemoteDirectory>(`${sshHosts}/${encodeURIComponent(id)}/browse`, post({ path })),
  remoteOpen: (hostId: string, path: string) => request<RemoteWorkspaceInfo>(`${sshSpaces}/open`, post({ hostId, path })),
  remoteClose: (id: string) => request<null>(`${sshSpaces}/${encodeURIComponent(id)}`, { method: "DELETE" }),
  remoteRegistry: (id: string) => request<WorktreeOverview>(`${sshSpaces}/${encodeURIComponent(id)}/worktrees`),
  remoteTree: (id: string, path: string) => request<RemoteDirectory>(`${sshSpaces}/${encodeURIComponent(id)}/tree`, post({ path })),
  remoteFile: (id: string, path: string) => request<{ text: string; binary: boolean; bytes: number }>(`${sshSpaces}/${encodeURIComponent(id)}/file`, post({ path })),
  remoteChangeDiff: (targetId: string, scope: string, path: string) => request<DiffDocument>(`/api/git/remote/diff?${new URLSearchParams({ targetId, scope, path })}`),
  authStatus: () => request<{ authenticated: boolean }>("/api/auth/status"),
  login: (password: string) => request<{ authenticated: boolean }>("/api/auth/login", { method: "POST", body: JSON.stringify({ password }) }),
  logout: () => request<{ authenticated: boolean }>("/api/auth/logout", { method: "POST" }),
  workspace: () => request<WorkspaceInfo>("/api/workspace"),
  workspaceSnapshot: () => request<WorkspaceInfo>("/api/workspace?snapshot=1"),
  retryWorkspace: (initializationId: string) => request<WorkspaceInfo>("/api/workspace/retry", { method: "POST", body: JSON.stringify({ initializationId }) }),
  openWorkspace: (path: string) => request<WorkspaceInfo>("/api/workspace/open", { method: "POST", body: JSON.stringify({ path, background: true }) }),
  workspaceChangeSummary: (paths: string[]) => request<WorkspaceChangeSummary[]>("/api/workspaces/change-summary", { method: "POST", body: JSON.stringify({ paths }) }),
  closeWorkspace: () => request<null>("/api/workspace/close", { method: "POST" }),
  tree: (path = "") => request<FileTreeEntry[]>(`/api/files/tree?path=${encodeURIComponent(path)}`),
  file: (path: string) => request<FileContent>(`/api/files/content?path=${encodeURIComponent(path)}`),
  save: (path: string, content: string, expectedVersion: string) => request<FileContent>("/api/files/content", { method: "PUT", body: JSON.stringify({ path, content, expectedVersion }) }),
  createFile: (path: string) => request<FileContent>("/api/files", { method: "POST", body: JSON.stringify({ path }) }),
  createDirectory: (path: string) => request<null>("/api/directories", { method: "POST", body: JSON.stringify({ path }) }),
  rename: (from: string, to: string) => request<null>("/api/files/rename", { method: "PATCH", body: JSON.stringify({ from, to }) }),
  remove: (path: string, recursive = false) => request<null>(`/api/files?path=${encodeURIComponent(path)}&recursive=${recursive}&confirmed=true`, { method: "DELETE" }),
  absolutePath: (path: string) => request<string>(`/api/files/absolute-path?path=${encodeURIComponent(path)}`),
  repositories: () => request<GitRepositoryInfo[]>("/api/git/repositories"),
  remoteHosts: () => request<RemoteGitHostInfo[]>("/api/git/remote-hosts"),
  remoteTargets: () => request<RemoteGitTargetInfo[]>("/api/git/remote-targets"),
  remoteTest: (targetId: string) => request<{ targetId: string; connected: boolean; repository: GitRepositoryInfo; status: GitStatusSnapshot }>(`/api/git/remote-targets/${encodeURIComponent(targetId)}/test`, { method: "POST" }),
  remoteStatus: (targetId: string) => request<GitStatusSnapshot>(`/api/git/remote/status?targetId=${encodeURIComponent(targetId)}`),
  remoteRefs: (targetId: string) => request<Array<{ fullName: string; name: string; target: string; kind: string }>>(`/api/git/remote/refs?targetId=${encodeURIComponent(targetId)}`),
  remoteBranches: (targetId: string) => request<GitBranchInfo[]>(`/api/git/remote/branches?targetId=${encodeURIComponent(targetId)}`),
  remoteGraph: (targetId: string, cursor = 0, options: { scope?: HistoryScope; ref?: string; graphRevision?: string } = {}) => request<GitHistoryPage>(`/api/git/remote/graph?${new URLSearchParams({ targetId, cursor: String(cursor), limit: "100", ...options })}`),
  remoteHistory: (targetId: string, cursor = 0, options: { scope?: HistoryScope; ref?: string; graphRevision?: string } = {}) => request<GitHistoryPage>(`/api/git/remote/history?${new URLSearchParams({ targetId, cursor: String(cursor), limit: "100", ...options })}`),
  remoteRefresh: (targetId: string) => request<null>(`/api/git/remote-targets/${encodeURIComponent(targetId)}/refresh`, { method: "POST" }),
  remoteWorktrees: (targetId: string) => request<WorktreeOverview>(`/api/git/remote/worktrees?view=registry&targetId=${encodeURIComponent(targetId)}`),
  remoteWorktreeStatus: (targetId: string, id: string) => request<WorktreeStatus>(`/api/git/remote/worktrees/${encodeURIComponent(id)}/status?targetId=${encodeURIComponent(targetId)}`),
  remoteCommit: (targetId: string, hash: string) => request<GitCommitDetail>(`/api/git/remote/commits/${encodeURIComponent(hash)}?targetId=${encodeURIComponent(targetId)}`),
  remoteCommitDiff: (targetId: string, hash: string, path?: string) => request<DiffDocument>(`/api/git/remote/diff/commits/${encodeURIComponent(hash)}?targetId=${encodeURIComponent(targetId)}${path ? `&path=${encodeURIComponent(path)}` : ""}`),
  selectRepository: (repositoryId: string) => request<WorkspaceInfo>("/api/git/repository/select", { method: "POST", body: JSON.stringify({ repositoryId }) }),
  gitStatus: (repositoryId?: string) => request<GitStatusSnapshot>(`/api/git/status${repositoryId ? `?repositoryId=${encodeURIComponent(repositoryId)}` : ""}`),
  refs: (repositoryId: string) => request<Array<{ fullName: string; name: string; kind: string }>>(`/api/git/refs?repositoryId=${encodeURIComponent(repositoryId)}`),
  branches: (repositoryId?: string) => request<GitBranchInfo[]>(`/api/git/branches${repositoryId ? `?repositoryId=${encodeURIComponent(repositoryId)}` : ""}`),
  switchBranch: (name: string, kind: "local" | "remote", allowDirty = false, repositoryId?: string) => request<{ workspace: WorkspaceInfo; status: GitStatusSnapshot }>("/api/git/switch", { method: "POST", body: JSON.stringify({ name, kind, allowDirty, repositoryId }) }),
  history: (cursor = 0, repositoryId?: string, options: { scope?: HistoryScope; ref?: string; graphRevision?: string } = {}) => request<GitHistoryPage>(`/api/git/history?${new URLSearchParams({ cursor: String(cursor), limit: "100", ...(repositoryId ? { repositoryId } : {}), ...options })}`),
  graph: (cursor = 0, repositoryId?: string, options: { scope?: HistoryScope; ref?: string; graphRevision?: string } = {}) => request<GitHistoryPage>(`/api/git/graph?${new URLSearchParams({ cursor: String(cursor), limit: "100", ...(repositoryId ? { repositoryId } : {}), ...options })}`),
  sync: (repositoryGroupId: string) => request<GitFetchResult | null>(`/api/git/sync?repositoryGroupId=${encodeURIComponent(repositoryGroupId)}`),
  fetch: (repositoryGroupId: string) => request<GitFetchResult>("/api/git/fetch", { method: "POST", body: JSON.stringify({ repositoryGroupId }) }),
  worktrees: () => request<WorktreeOverview>("/api/git/worktrees"),
  removalPreview: (worktreeId: string) => request<RemovalPreview>(`/api/git/worktrees/${encodeURIComponent(worktreeId)}/removal-preview`, { method: "POST" }),
  editorState: (workspaceId: string, paths: string[], dirtyPaths: string[]) => request<null>("/api/git/editor-state", { method: "POST", body: JSON.stringify({ workspaceId, paths, dirtyPaths }) }),
  commit: (hash: string, repositoryId?: string) => request<GitCommitDetail>(`/api/git/commits/${hash}${repositoryId ? `?repositoryId=${encodeURIComponent(repositoryId)}` : ""}`),
  diff: (scope: "working" | "staged" | "all", path?: string, repositoryId?: string) => request<DiffDocument>(`/api/git/diff?scope=${scope}${path ? `&path=${encodeURIComponent(path)}` : ""}${repositoryId ? `&repositoryId=${encodeURIComponent(repositoryId)}` : ""}`),
  commitDiff: (hash: string, path?: string, repositoryId?: string) => request<DiffDocument>(`/api/git/diff/commits/${hash}?${path ? `path=${encodeURIComponent(path)}&` : ""}${repositoryId ? `repositoryId=${encodeURIComponent(repositoryId)}` : ""}`)
};
