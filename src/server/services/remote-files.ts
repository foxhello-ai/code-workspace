import { posix } from "node:path";
import type { RemoteDirectory } from "../../shared/contracts.js";
import { config } from "../config.js";
import { AppError } from "../errors.js";
import { checkGitDirs, runSsh, runSshProtocol, type SshGitHost } from "../infrastructure/git-runner.js";

const denied = () => new AppError(403, "REMOTE_PATH_DENIED", "请选择授权根目录内的有效路径");
export function remotePath(value: string, root?: string) {
  if (typeof value !== "string" || !value.startsWith("/") || value.length > 4096 || /[\x00-\x1f]/.test(value)
    || value.split("/").some(part => /^(\.\.|\.git|\.ssh)$/i.test(part))) throw denied();
  const path = posix.resolve(value);
  if (root && root !== "/" && path !== root && !path.startsWith(`${root}/`)) throw denied();
  return path;
}

// Git's common directory is intentionally allowed to end in .git. It is
// metadata selected by Git, not a browser-readable file path.
export function remoteGitCommonPath(value: string, root?: string) {
  if (typeof value !== "string" || !value.startsWith("/") || value.length > 4096 || /[\x00-\x1f]/.test(value)
    || value.split("/").some(part => /^(\.\.|\.ssh)$/i.test(part))) throw denied();
  const path = posix.resolve(value);
  if (root && root !== "/" && path !== root && !path.startsWith(`${root}/`)) throw denied();
  return path;
}

// Fixed POSIX programs, no remote runtime or uploaded helper. Check the physical
// working directory before listing/reading; never expand a client path as shell code.
const enter = `
unset CDPATH
cd -P "$1" 2>/dev/null || exit 91
base=$(pwd -P) || exit 91
[ "$base" = "$1" ] || exit 91
if [ -n "$2" ]; then
  cd -P "./$2" 2>/dev/null || exit 91
  [ "$(pwd -P)" = "\${base%/}/$2" ] || exit 91
fi
[ -r . ] && [ -x . ] || exit 91
`;
function directoryCommand(host: SshGitHost, root: string, path: string, program: string, args: string[] = [], timeoutMs?: number) {
  const base = remotePath(root);
  const relative = posix.relative(base, remotePath(path, base));
  return runSsh(host, ["env", "LC_ALL=C", "GIT_OPTIONAL_LOCKS=0", "GIT_TERMINAL_PROMPT=0", "sh", "-c", enter + program, "cw", base, relative, ...args], { timeoutMs });
}

export async function testSshHost(host: SshGitHost) {
  const data = host.forcedCommand
    ? await runSshProtocol(host, "probe", [])
    : await runSsh(host, ["sh", "-c", 'command -v git >/dev/null || exit 92; printf "%s\\0" "$HOME"; git --version']);
  const [home, git] = data.toString().split("\0");
  if (!home?.startsWith("/") || !git?.startsWith("git version")) throw new AppError(503, "REMOTE_INVALID_RESPONSE", "SSH 返回了非预期内容，请检查登录脚本");
  return { home, git: git.trim() };
}

export async function listRemoteDirectory(host: SshGitHost, root: string, path: string, dirsOnly: boolean): Promise<RemoteDirectory> {
  const data = host.forcedCommand ? await runSshProtocol(host, "list", [remotePath(root), remotePath(path, root), dirsOnly ? "dirs" : "files"]) : await directoryCommand(host, root, path, `
n=0
for f in ./* ./.[!.]* ./..?*; do
  [ ! -L "$f" ] || continue
  case "$f" in ./.git|./.ssh) continue;; esac
  if [ -d "$f" ]; then
    kind=d; if [ -e "$f/.git" ]; then kind=g; fi
  elif [ "$3" = files ] && [ -f "$f" ]; then kind=f
  else continue; fi
  n=$((n+1)); if [ "$n" -gt 2000 ]; then printf 'limit\\0'; break; fi
  printf '%s%s\\0' "$kind" "\${f#./}"
done
`, [dirsOnly ? "dirs" : "files"]);
  const fields = data.toString().split("\0").filter(Boolean);
  const truncated = fields.at(-1) === "limit";
  if (truncated) fields.pop();
  const entries = fields.map(field => ({ name: field.slice(1), directory: field[0] !== "f", repository: field[0] === "g" }))
    .filter(item => !/[\x00-\x1f/]/.test(item.name) && !/^(\.ssh|\.git)$/i.test(item.name))
    .sort((a,b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, "zh-CN", { numeric: true }));
  return { path, root, entries, truncated };
}

export async function readRemoteFile(host: SshGitHost, root: string, path: string) {
  const file = remotePath(path, root);
  if (file === root) throw denied();
  const max = Math.min(config.fileReadonlyBytes, 2 * 1024 * 1024);
  const data = host.forcedCommand ? await runSshProtocol(host, "read", [root, file, String(max + 1)]) : await directoryCommand(host, root, posix.dirname(file), `
f="./$3"
[ ! -L "$f" ] && [ -f "$f" ] && [ -r "$f" ] || exit 91
head -c "$4" "$f" || exit 91
`, [posix.basename(file), String(max + 1)]);
  if (data.length > max) throw new AppError(413, "REMOTE_FILE_TOO_LARGE", "文件超过远程预览大小限制");
  return data;
}

export async function discoverRemoteRepositories(host: SshGitHost, root: string, path: string) {
  const depth = Math.min(6, Math.max(0, Math.floor(config.gitDiscoveryDepth) || 0));
  const limit = Math.min(1000, Math.max(1, Math.floor(config.gitDiscoveryMaxDirs) || 1));
  const data = host.forcedCommand
    ? await runSshProtocol(host, "discover", [remotePath(root), remotePath(path, root), String(depth), String(limit)], { timeoutMs: config.gitDiscoveryTimeoutMs })
    : await directoryCommand(host, root, path, `
${checkGitDirs}
command -v git >/dev/null || exit 92
count=0
walk() {
  count=$((count+1)); if [ "$count" -gt "$limit" ]; then printf 'limit\\0'; exit 0; fi
  if [ ! -r "$1" ] || [ ! -x "$1" ]; then printf 'skip\\0'; return; fi
  if [ -e "$1/.git" ]; then
    if common=$(check_git_dirs "$1" "$base"); then
      printf 'repo%s\\0common%s\\0' "$1" "$common"
    else printf 'skip\\0'; fi
  fi
  [ "$2" -gt 0 ] || return 0
  for child in "$1"/*; do
    [ -d "$child" ] && [ ! -L "$child" ] || continue
    case "\${child##*/}" in node_modules|vendor|dist|build|target) continue;; esac
    walk "$child" "$(( $2 - 1 ))"
  done
}
limit=$4
walk . "$3"
`, [String(depth), String(limit)], config.gitDiscoveryTimeoutMs);
  const fields = data.toString().split("\0");
  const groups = new Map<string, string[]>();
  let skipped = fields.filter(f => f === "skip").length;
  for (let i = 0; i < fields.length; i++) {
    if (!fields[i].startsWith("repo.") || !fields[i+1]?.startsWith("common")) continue;
    const dir = remotePath(posix.join(path, fields[i].slice(4)), path);
    const common = fields[++i].slice(6);
    let safeCommon: string;
    try { safeCommon = remoteGitCommonPath(common, root); }
    catch { skipped++; continue; }
    const members = groups.get(safeCommon) ?? [];
    if (safeCommon === `${dir}/.git`) members.unshift(dir);
    else members.push(dir);
    groups.set(safeCommon, members);
  }
  return { groups: [...groups.values()], skipped, truncated: fields.includes("limit") };
}
