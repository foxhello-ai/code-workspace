import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadRemoteGitConfig } from "./services/remote-git-manager.js";

const guard = path.resolve("scripts/code-workspace-ssh-guard.py");
let dir: string, root: string, repo: string;
function invoke(input: string | unknown[]) {
  const command = typeof input === "string" ? input : `cw-remote-v1 ${Buffer.from(JSON.stringify(input)).toString("base64url")}`;
  const result = spawnSync("/usr/bin/python3", ["-I", guard, root], {
    env: { ...process.env, SSH_ORIGINAL_COMMAND: command }, encoding: "utf8", timeout: 10000
  });
  expect(result.error).toBeUndefined();
  expect(result.stderr).toBe("");
  return result;
}

beforeAll(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), "cw-guard-")));
  root = path.join(dir, "授权 root");
  repo = path.join(root, "repo");
  await mkdir(repo, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: repo });
  await writeFile(path.join(repo, "demo"), "hello");
  await symlink(dir, path.join(root, "outside"));
});
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

describe("sshd ForceCommand", () => {
  it("probes Git, lists, discovers and bounds reads without accepting shell commands", () => {
    expect(invoke(["probe"]).stdout).toContain("\0git version");
    expect(invoke(["list", root, root, "dirs"]).stdout).toBe("grepo\0");
    expect(invoke(["read", root, `${repo}/demo`, "3"]).stdout).toBe("hel");
    expect(invoke(["discover", root, root, "1", "20"]).stdout).toBe(`repo./repo\0common${repo}/.git\0`);
    for (const request of ["", "cat /etc/passwd", "rm -rf /tmp/test", "git status", "internal-sftp", "cw-remote-v1 !", ["read", root, {}, "3"], ["list", dir, dir, "files"]]) {
      expect(invoke(request).status).toBe(94);
    }
    for (const file of [dir, `${root}/outside`, `${repo}/.git/config`, `${repo}/../repo/demo`]) {
      expect(invoke(["read", root, file, "20"]).status).toBe(91);
    }
  }, 30000);

  it("checks the full argv before Git and denies writes, shell helpers and unrestricted config", () => {
    for (const args of [["--git-dir=/etc", "status"], ["--work-tree=/etc", "status"], ["-c", "core.sshCommand=false", "status"],
      ["config", "--list"], ["config", "--global", "user.name", "write"], ["worktree", "prune"], ["symbolic-ref", "HEAD", "refs/heads/new"],
      ["diff", "--output=out"], ["log", "--ext-diff"], ["show", "HEAD:../demo"], ["rev-parse", "--git-dir"], ["fetch"]]) {
      expect(invoke(["git", root, repo, ...args]).status, args.join(" ")).toBe(94);
    }
  }, 30000);

  it("rejects external gitdir/commondir pointers and repository-defined helpers", async () => {
    const linked = path.join(root, "linked");
    await mkdir(linked);
    await writeFile(`${linked}/.git`, `gitdir: ${dir}\n`);
    const query = (path: string) => invoke(["git", root, path, "rev-parse", "--show-toplevel"]);
    expect(query(linked).status).toBe(93);
    await writeFile(`${linked}/.git`, `gitdir: ${repo}/.git\n`);
    await writeFile(`${repo}/.git/commondir`, `${dir}\n`);
    expect(query(linked).status).toBe(93);
    await rm(`${repo}/.git/commondir`);
    execFileSync("git", ["config", "filter.example.clean", "false"], { cwd: repo });
    expect(query(repo).status).toBe(93);
  });

  it("locks guarded profiles to server configuration and hides credential paths", async () => {
    const file = path.join(dir, "hosts.json");
    const host = { id: "guard", sshHost: "test.invalid", forcedCommand: true, user: "reader", identityFile: "/srv/reader", rootPath: root };
    await writeFile(file, JSON.stringify({ hosts: [host] }));
    const app = await buildApp({ disableAuth: true, remoteGitConfig: await loadRemoteGitConfig(file), remoteGitConfigPath: file });
    try {
      const url = "/api/git/remote-hosts";
      const hosts = await app.inject({ url });
      expect(hosts.json().data[0].forcedCommand).toBe(true);
      expect(hosts.body).not.toContain("/srv/reader");
      for (const method of ["PUT", "DELETE"] as const) {
        const result = await app.inject({ method, url: `${url}/guard`, headers: { "x-code-workspace-session": "one" },
          payload: method === "PUT" ? { ...host, forcedCommand: false, sshHost: "changed" } : undefined });
        expect(result.statusCode).toBe(403);
      }
      expect(JSON.parse(await readFile(file, "utf8")).hosts).toEqual([host]);
    } finally { await app.close(); }
  });
});
