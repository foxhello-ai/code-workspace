import type { FastifyInstance, FastifyRequest } from "fastify";
import type { RemoteHostInput } from "../shared/contracts.js";
import { AppError } from "./errors.js";
import { RemoteGitManager } from "./services/remote-git-manager.js";
import { hostInput, sshAliases } from "./services/remote-hosts.js";
import { testSshHost } from "./services/remote-files.js";

function canManage(request: FastifyRequest, allowRemoteManagement = false) {
  const loopback = ["127.0.0.1", "localhost", "::1", "::ffff:127.0.0.1"];
  // Binding the service to 0.0.0.0/:: is compatible with local administration;
  // the request itself must still originate from loopback and must not carry
  // proxy forwarding headers.
  const hasSession = Boolean(request.headers["x-code-workspace-session"]);
  const local = loopback.includes(request.ip)
    && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(request.headers.host ?? "")
    && !request.headers.forwarded && !request.headers["x-forwarded-for"] && !request.headers["x-forwarded-host"];
  // Remote administration is opt-in. The normal application auth hook still
  // runs before this route, so this branch is only reachable by an
  // authenticated browser session in production.
  return hasSession && (local || allowRemoteManagement);
}
function requireAdmin(request: FastifyRequest, allowRemoteManagement: boolean) {
  if (!canManage(request, allowRemoteManagement)) throw new AppError(403, "SSH_ADMIN_REQUIRED", "仅允许从中心服务本机直接管理 SSH 主机");
}

export function registerRemoteWorkspaceRoutes(app: FastifyInstance, remote: RemoteGitManager, session: (r: FastifyRequest) => string, options: { allowRemoteManagement?: boolean } = {}) {
  const allowRemoteManagement = options.allowRemoteManagement === true;
  const hosts = "/api/git/remote-hosts";
  type Host = { hostId: string };
  type Workspace = { id: string };
  app.get(`${hosts}/management`, async request => ({ data: { canManage: canManage(request, allowRemoteManagement) }, requestId: request.id }));
  app.get(`${hosts}/aliases`, async request => {
    requireAdmin(request, allowRemoteManagement);
    return { data: await sshAliases(), requestId: request.id };
  });
  app.post<{ Body: RemoteHostInput }>(`${hosts}/probe`, async request => {
    requireAdmin(request, allowRemoteManagement);
    return { data: await testSshHost(hostInput(request.body, undefined, true)), requestId: request.id };
  });
  for (const method of ["POST", "PUT", "DELETE"] as const) {
    app.route<{ Params: Host; Body: RemoteHostInput }>({ method, url: method === "POST" ? hosts : `${hosts}/:hostId`, handler: async request => {
      requireAdmin(request, allowRemoteManagement);
      if (method !== "DELETE" && !request.body) throw new AppError(400, "INVALID_SSH_HOST", "请填写主机配置");
      return { data: await remote.changeHost(request.params.hostId, method === "DELETE" ? null : request.body), requestId: request.id };
    } });
  }
  app.post<{ Params: Host }>(`${hosts}/:hostId/test`, async request => ({ data: await testSshHost(remote.host(request.params.hostId)), requestId: request.id }));
  app.post<{ Params: Host; Body: { path: string } }>(`${hosts}/:hostId/browse`, async request => ({
    data: await remote.browse(request.params.hostId, request.body?.path), requestId: request.id
  }));
  const spaces = "/api/git/remote-workspaces";
  app.post<{ Body: Host & { path: string } }>(`${spaces}/open`, async request => ({
    data: await remote.open(session(request), request.body?.hostId, request.body?.path), requestId: request.id
  }));
  app.delete<{ Params: Workspace }>(`${spaces}/:id`, async request => {
    remote.close(session(request), request.params.id);
    return { data: null, requestId: request.id };
  });
  app.get<{ Params: Workspace }>(`${spaces}/:id/worktrees`, async request => ({ data: await remote.registry(session(request), request.params.id), requestId: request.id }));
  for (const action of ["tree", "file"] as const) app.post<{ Params: Workspace; Body: { path: string } }>(`${spaces}/:id/${action}`, async request => ({
    data: await remote.files(session(request), request.params.id, request.body?.path, action === "file"), requestId: request.id
  }));
}
