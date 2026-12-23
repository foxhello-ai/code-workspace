import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RemoteHostInput } from "../../shared/contracts.js";
import { AppError } from "../errors.js";
import { remotePath } from "./remote-files.js";
import type { RemoteGitConfig, RemoteGitHostConfig } from "./remote-git-source.js";

const hostname = /^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,252}$/;
type SshProfile = { hostName?: string; user?: string; port?: number; identityFile?: string; knownHostsFile?: string };

const username = /^[a-zA-Z0-9_][\w.-]{0,63}$/;
function validFile(value: string) {
  return typeof value === "string" && (path.isAbsolute(value) || value.startsWith("~/"))
    && !/[\x00-\x1f\x7f"'`%$\\]/.test(value) && !value.split("/").includes("..");
}

export function validateSshProfile(alias: string, profile: SshProfile) {
  const { hostName, user, port, identityFile, knownHostsFile } = profile;
  if (typeof alias !== "string" || !hostname.test(alias)
    || (hostName !== undefined && (typeof hostName !== "string" || !hostname.test(hostName)))
    || (user !== undefined && (typeof user !== "string" || !username.test(user)))
    || (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535))
    || (identityFile !== undefined && !validFile(identityFile))
    || (knownHostsFile !== undefined && !validFile(knownHostsFile))) {
    throw new AppError(400, "INVALID_SSH_HOST", "请检查 SSH 地址、用户名、端口及密钥或 known_hosts 文件路径");
  }
  return profile;
}

// Do not try to reproduce OpenSSH's conditional configuration language. Only
// import whole literal Host blocks. A Match block ends the current Host scope.
function literalHosts(line: string) {
  const names = line.match(/^Host(?:\s*=\s*|\s+)(.+)$/i)?.[1].split(/\s+/).map(v => v.replace(/^"(.*)"$/, "$1"));
  return names?.every(name => hostname.test(name)) ? names : [];
}
function configLines(content: string) {
  return content.split(/\r?\n/).map(line => line.replace(/(?:^|\s+)#.*$/, "").trim());
}

export function resolveSshProfile(alias: string, file = path.join(os.homedir(), ".ssh", "config")): SshProfile | undefined {
  let content: string;
  try { content = readFileSync(file, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new AppError(403, "SSH_CONFIG_DENIED", "无法读取服务端 SSH Config");
  }
  let active = false;
  let matched = false;
  const profile: SshProfile = {};
  for (const line of configLines(content)) {
    if (/^(?:Host|Match)\b/i.test(line)) {
      active = literalHosts(line).some(name => name.toLowerCase() === alias.toLowerCase());
      matched ||= active;
      continue;
    }
    if (!active) continue;
    const entry = line.match(/^(HostName|User|Port|IdentityFile|UserKnownHostsFile)(?:\s*=\s*|\s+)(.*)$/i);
    if (!entry) continue;
    const value = entry[2].match(/^(?:"([^"\r\n]+)"|([^\s"]+))$/);
    if (!value) throw new AppError(400, "INVALID_SSH_HOST", "SSH 安全配置仅支持单个固定值");
    const field = value[1] ?? value[2];
    switch (entry[1].toLowerCase()) {
      case "hostname": profile.hostName ??= field; break;
      case "user": profile.user ??= field; break;
      case "port": profile.port ??= /^\d+$/.test(field) ? Number(field) : NaN; break;
      case "identityfile": profile.identityFile ??= field; break;
      case "userknownhostsfile": profile.knownHostsFile ??= field; break;
    }
  }
  return matched ? validateSshProfile(alias, profile) : undefined;
}

export async function sshAliases(file = path.join(os.homedir(), ".ssh", "config")) {
  const content = await readFile(file, "utf8").catch(error => {
    if (error.code === "ENOENT") return "";
    throw new AppError(403, "SSH_CONFIG_DENIED", "无法读取服务端 SSH Config");
  });
  return [...new Set(configLines(content).flatMap(literalHosts))].sort();
}

export function hostInput(input: RemoteHostInput, previous?: RemoteGitHostConfig, probe = false): RemoteGitHostConfig {
  if (!input || (input.name !== undefined && (typeof input.name !== "string" || input.name.length > 100))) {
    throw new AppError(400, "INVALID_SSH_HOST", "请检查 SSH 主机配置");
  }
  validateSshProfile(input.sshHost, { user: input.user, port: input.port });
  const rootPath = probe ? undefined : remotePath(input.rootPath!);
  const defaultPath = probe ? undefined : remotePath(input.defaultPath || rootPath!, rootPath);
  // Browser input cannot supply connection files or change the guard policy.
  const saved = previous?.sshHost === input.sshHost ? previous : undefined;
  const profile = resolveSshProfile(input.sshHost);
  return { id: previous?.id ?? randomUUID(), name: input.name?.trim() || input.sshHost, sshHost: input.sshHost,
    hostName: saved?.hostName ?? profile?.hostName, user: input.user ?? saved?.user ?? profile?.user,
    port: input.port ?? saved?.port ?? profile?.port, rootPath, defaultPath,
    identityFile: saved?.identityFile ?? profile?.identityFile, knownHostsFile: saved?.knownHostsFile ?? profile?.knownHostsFile,
    repositories: saved && rootPath ? saved.repositories.filter(r => rootPath === "/" || r.path === rootPath || r.path.startsWith(`${rootPath}/`)) : [] };
}

export async function persistHosts(file: string, data: RemoteGitConfig) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    await rename(tmp, file);
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
    throw new AppError(500, "SSH_CONFIG_WRITE_FAILED", "主机配置保存失败，请检查服务端目录权限");
  }
}
