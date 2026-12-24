import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

function envFileValue(key: string) {
  const file = path.resolve(process.cwd(), ".env");
  if (!existsSync(file)) return "";
  const line = readFileSync(file, "utf8").split(/\r?\n/).find((item) => item.startsWith(`${key}=`));
  return line?.slice(key.length + 1).trim() ?? "";
}

export const config = {
  serviceInstanceId: process.env.CODE_WORKSPACE_INSTANCE_ID ?? "",
  host: process.env.HOST ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 43110),
  fileWarnBytes: Number(process.env.FILE_WARN_BYTES ?? 2 * 1024 * 1024),
  fileReadonlyBytes: Number(process.env.FILE_READONLY_BYTES ?? 10 * 1024 * 1024),
  gitFetchTimeoutMs: Number(process.env.GIT_FETCH_TIMEOUT_MS ?? 60_000),
  gitWorktreeLimit: Number(process.env.GIT_WORKTREE_LIMIT ?? 200),
  gitStatusLimit: Number(process.env.GIT_STATUS_LIMIT ?? 40),
  gitTimeoutMs: Number(process.env.GIT_TIMEOUT_MS ?? 10_000),
  gitMaxOutputBytes: Number(process.env.GIT_MAX_OUTPUT_BYTES ?? 50 * 1024 * 1024),
  gitDiscoveryDepth: Number(process.env.GIT_DISCOVERY_DEPTH ?? 1),
  gitDiscoveryMaxDirs: Number(process.env.GIT_DISCOVERY_MAX_DIRS ?? 200),
  gitDiscoveryTimeoutMs: Number(process.env.GIT_DISCOVERY_TIMEOUT_MS ?? 5000),
  watchDebounceMs: Number(process.env.WATCH_DEBOUNCE_MS ?? 250),
  watchMaxFiles: Number(process.env.WATCH_MAX_FILES ?? 5000),
  remoteGitConfigPath: process.env.REMOTE_GIT_CONFIG ?? "",
  // Host CRUD stays local-only by default. Set this explicitly when the
  // authenticated web UI is intentionally exposed to trusted administrators.
  remoteGitAllowRemoteManagement: /^(1|true|yes)$/i.test(process.env.REMOTE_GIT_ALLOW_REMOTE_MANAGEMENT ?? envFileValue("REMOTE_GIT_ALLOW_REMOTE_MANAGEMENT")),
  remoteGitCacheMs: Number(process.env.REMOTE_GIT_CACHE_MS ?? 30_000),
  // Connection multiplexing is intentionally opt-in; zero removes the
  // long-lived control socket from the default credential boundary.
  remoteGitSshControlPersistMs: Number(process.env.REMOTE_GIT_SSH_CONTROL_PERSIST_MS ?? 0),
  appPassword: process.env.APP_PASSWORD ?? (process.env.NODE_ENV === "test" ? "test-password" : envFileValue("APP_PASSWORD"))
};
