import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "../config.js";
import { AppError } from "../errors.js";

export interface GitRunOptions {
  allowFailure?: boolean;
  timeoutMs?: number;
  write?: boolean;
  network?: boolean;
}

export interface GitCommandRunner {
  readonly hideRemoteAddresses?: boolean;
  run(args: string[], options?: GitRunOptions): Promise<Buffer>;
  text(args: string[], options?: GitRunOptions): Promise<string>;
}

function runProcess(command: string, commandArgs: string[], options: GitRunOptions, deadline?: number, cwd?: string, env?: NodeJS.ProcessEnv): Promise<Buffer> {
  const timeoutMs = Math.min(options.timeoutMs ?? config.gitTimeoutMs, deadline ? deadline - Date.now() : Infinity);
  if (timeoutMs <= 0) return Promise.reject(new AppError(504, "GIT_TIMEOUT", "Git 查询超时"));
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, commandArgs, { cwd, shell: false, env, stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      reject(new AppError(503, "GIT_UNAVAILABLE", "无法运行 Git"));
      return;
    }
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let size = 0;
    let settled = false;
    const fail = (error: Error) => { if (!settled) { settled = true; clearTimeout(timer); child.kill("SIGKILL"); reject(error); } };
    const timer = setTimeout(() => fail(new AppError(504, "GIT_TIMEOUT", "Git 查询超时")), timeoutMs);
    child.on("error", () => fail(new AppError(503, "GIT_UNAVAILABLE", "无法运行 Git")));
    child.stdout.on("data", (chunk: Buffer) => { size += chunk.length; if (size > config.gitMaxOutputBytes) fail(new AppError(413, "GIT_OUTPUT_TOO_LARGE", "Git 输出超过限制")); else stdout.push(chunk); });
    child.stderr.on("data", (chunk: Buffer) => { size += chunk.length; if (size > config.gitMaxOutputBytes) fail(new AppError(413, "GIT_OUTPUT_TOO_LARGE", "Git 输出超过限制")); else stderr.push(chunk); });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (command === "ssh" && code === 91) reject(new AppError(403, "REMOTE_PATH_DENIED", "路径不可读、包含符号链接或超出授权目录"));
      else if (command === "ssh" && code === 92) reject(new AppError(503, "REMOTE_NO_GIT", "SSH 已连接，但远程环境找不到 Git"));
      else if (command === "ssh" && code === 93) reject(new AppError(403, "REMOTE_GIT_COMMON_DIR_DENIED", "Git 元数据目录不在授权范围内或不可用"));
      else if (command === "ssh" && code === 94) reject(new AppError(403, "REMOTE_GUARD_DENIED", "远端只读守卫拒绝了请求"));
      else if (command === "ssh" && code === 255) reject(new AppError(503, "SSH_CONNECTION_FAILED", "SSH 连接失败，请检查主机配置和网络"));
      else if (code !== 0 && !options.allowFailure) reject(new AppError(503, "GIT_COMMAND_FAILED", "Git 查询失败"));
      else resolve(Buffer.concat(stdout));
    });
  });
}

export class GitRunner implements GitCommandRunner {
  constructor(private cwd: string, private deadline?: number) {}

  run(args: string[], options: GitRunOptions = {}): Promise<Buffer> {
    return runProcess("git", args, options, this.deadline, this.cwd, { ...process.env, ...(options.write ? {} : { GIT_OPTIONAL_LOCKS: "0" }), LC_ALL: "C", ...(options.network ? { GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", GIT_SSH_COMMAND: "ssh -oBatchMode=yes -oConnectTimeout=10" } : {}) });
  }

  async text(args: string[], options?: GitRunOptions) { return (await this.run(args, options)).toString("utf8"); }
}

export interface SshGitHost {
  id: string;
  sshHost: string;
  /** Resolved HostName. OpenSSH never loads the user SSH config. */
  hostName?: string;
  rootPath?: string;
  /** The remote authorized_keys entry installs code-workspace-ssh-guard. */
  forcedCommand?: boolean;
  user?: string;
  port?: number;
  identityFile?: string;
  knownHostsFile?: string;
}

export function shellQuoteForSsh(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function sshDestination(host: SshGitHost) {
  return host.user ? `${host.user}@${host.sshHost}` : host.sshHost;
}

const controlNamespace = randomUUID();
function sshControlPath(host: SshGitHost) {
  if (host.forcedCommand || !process.getuid || !Number.isFinite(config.remoteGitSshControlPersistMs) || config.remoteGitSshControlPersistMs <= 0) return;
  const uid = process.getuid();
  const directory = `/tmp/cw-ssh-${uid}`;
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077)) return;
  } catch { return; }
  const profile = createHash("sha256").update(JSON.stringify([
    controlNamespace, host.id, host.sshHost, host.hostName, host.user, host.port,
    host.identityFile, host.knownHostsFile, host.rootPath, host.forcedCommand
  ])).digest("hex").slice(0, 16);
  return `${directory}/${profile}-%C`;
}

// Never ask OpenSSH to parse an untrusted config, even when the alias is unknown.
// In particular, ssh -G is not a safe parser for Match exec directives.
function transport(host: SshGitHost, command: string, options: GitRunOptions, deadline?: number) {
  const args = ["-F", "none"];
  for (const option of [
    "BatchMode=yes", "StrictHostKeyChecking=yes", "ConnectTimeout=10", "PreferredAuthentications=publickey",
    "RequestTTY=no", "ForwardAgent=no", "ForwardX11=no", "ClearAllForwardings=yes", "Tunnel=no",
    "PermitLocalCommand=no", "RemoteCommand=none", "ProxyCommand=none", "ProxyJump=none", "IdentityAgent=none", "IdentitiesOnly=yes",
    "UpdateHostKeys=no"
  ]) args.push("-o", option);
  const controlPath = sshControlPath(host);
  if (controlPath) args.push("-o", "ControlMaster=auto", "-o", `ControlPersist=${Math.max(1, Math.ceil(config.remoteGitSshControlPersistMs / 1000))}`, "-o", `ControlPath=${controlPath}`);
  else args.push("-o", "ControlMaster=no", "-o", "ControlPersist=no", "-o", "ControlPath=none");
  const expand = (value: string) => value.startsWith("~/") ? path.join(os.homedir(), value.slice(2)) : value;
  if (host.hostName) args.push("-o", `HostName=${host.hostName}`);
  if (host.port) args.push("-p", String(host.port));
  if (host.identityFile) args.push("-o", `IdentityFile="${expand(host.identityFile)}"`);
  if (host.knownHostsFile) args.push("-o", `UserKnownHostsFile="${expand(host.knownHostsFile)}"`);
  const { SSH_AUTH_SOCK, SSH_AGENT_PID, SSH_ASKPASS, SSH_ASKPASS_REQUIRE, ...env } = process.env;
  return runProcess("ssh", [...args, "--", sshDestination(host), command], options, deadline, undefined, env);
}

export function runSsh(host: SshGitHost, words: string[], options: GitRunOptions = {}, deadline?: number) {
  if (host.forcedCommand) return Promise.reject(new AppError(403, "REMOTE_GUARD_REQUIRED", "该主机仅允许使用远端只读守卫"));
  return transport(host, words.map(shellQuoteForSsh).join(" "), options, deadline);
}

type GuardOperation = "probe" | "list" | "read" | "discover" | "git";
export function runSshProtocol(host: SshGitHost, operation: GuardOperation, values: string[], options: GitRunOptions = {}, deadline?: number) {
  if (!host.forcedCommand) return Promise.reject(new AppError(500, "REMOTE_GUARD_NOT_ENABLED", "未启用远端只读守卫"));
  // sshd exposes the *literal* string as SSH_ORIGINAL_COMMAND. No shell quoting or token splitting.
  const payload = Buffer.from(JSON.stringify([operation, ...values])).toString("base64url");
  if (payload.length > 120000) return Promise.reject(new AppError(413, "REMOTE_GUARD_TOO_LARGE", "远程只读请求过大"));
  return transport(host, `cw-remote-v1 ${payload}`, options, deadline);
}

// Shared by discovery and every non-guard Git invocation. Resolve both metadata
// directories before the requested operation, including on registered worktrees.
export const checkGitDirs = `
check_git_dirs() (
  cd -P "$1" 2>/dev/null || exit 1
  [ -e .git ] && [ ! -L .git ] || exit 1
  dirs=$(git rev-parse --path-format=absolute --show-toplevel --git-dir --git-common-dir 2>/dev/null) || exit 1
  nl='
'
  [ "\${dirs%%"$nl"*}" = "$(pwd -P)" ] || exit 1
  dirs=\${dirs#*"$nl"}
  case "$dirs" in *"$nl"*) ;; *) exit 1;; esac
  for dir in "\${dirs%%"$nl"*}" "\${dirs#*"$nl"}"; do
    case "$dir" in "\${2%/}"/*) ;; *) exit 1;; esac
    case "$dir/" in *"$nl"*|*/.[sS][sS][hH]/*) exit 1;; esac
    [ "$(cd -P "$dir" 2>/dev/null && pwd -P)" = "$dir" ] || exit 1
  done
  printf '%s' "$dir"
)
`;

export class SshGitRunner implements GitCommandRunner {
  constructor(private host: SshGitHost, private repositoryPath: string, private deadline?: number) {}

  get hideRemoteAddresses() { return this.host.forcedCommand === true; }

  run(args: string[], options: GitRunOptions = {}) {
    const readOnlyCommands = ["status", "worktree", "config", "rev-parse", "rev-list", "symbolic-ref", "for-each-ref", "merge-base", "log", "show", "diff", "check-ignore", "ls-files"];
    if (options.write || options.network || !readOnlyCommands.includes(args[0])) {
      return Promise.reject(new AppError(403, "REMOTE_GIT_READ_ONLY", "SSH 远程 Git 目标为只读"));
    }
    if (this.host.forcedCommand) {
      if (!this.host.rootPath) return Promise.reject(new AppError(403, "REMOTE_GUARD_REQUIRED", "远端守卫需要固定授权根目录"));
      return runSshProtocol(this.host, "git", [this.host.rootPath, this.repositoryPath, ...args], options, this.deadline);
    }
    const env = ["env", "LC_ALL=C", "GIT_OPTIONAL_LOCKS=0", "GIT_TERMINAL_PROMPT=0", "GIT_LITERAL_PATHSPECS=1", "GIT_ALLOW_PROTOCOL=", "GIT_NO_LAZY_FETCH=1"];
    const checked = `unset CDPATH
${checkGitDirs}
cd -P "$1" 2>/dev/null || exit 91
[ "$(pwd -P)" = "$1" ] || exit 91
check_git_dirs . "$2" >/dev/null || exit 93
shift 2
exec git --no-pager -c core.fsmonitor=false -c core.hooksPath=/dev/null -c protocol.allow=never "$@"`;
    return runSsh(this.host, [...env, "sh", "-c", checked, "cw", this.repositoryPath, this.host.rootPath ?? this.repositoryPath, ...args], options, this.deadline);
  }

  async text(args: string[], options?: GitRunOptions) { return (await this.run(args, options)).toString("utf8"); }
}
