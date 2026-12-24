import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { config as settings } from "./config.js";
import { buildApp } from "./app.js";
import { resolveSshProfile, sshAliases } from "./services/remote-hosts.js";
import { loadRemoteGitConfig } from "./services/remote-git-manager.js";

let app: Awaited<ReturnType<typeof buildApp>>, dir: string, root: string, profiles: string;
const headers = { "x-code-workspace-session": "one" };
const call = (url: string, body?: object, method: "GET" | "POST" | "PUT" | "DELETE" = body ? "POST" : "GET", session = "one") => app.inject({
  url: `/api/git/remote-${url}`, method, payload: body, headers: { "x-code-workspace-session": session }
});
const input = () => ({ sshHost: "mock", name: "Test", rootPath: root, defaultPath: root });
async function createHost() {
  const created = await call("hosts", input());
  expect(created.statusCode).toBe(200);
  return created.json().data.id as string;
}

const discoveryTimeout = settings.gitDiscoveryTimeoutMs;
const remoteManagementDefault = settings.remoteGitAllowRemoteManagement;
beforeEach(async () => {
  settings.remoteGitAllowRemoteManagement = false;
  // Parallel suites launch multiple real Git binaries on the same machine.
  settings.gitDiscoveryTimeoutMs = 20000;
  dir = await realpath(await mkdtemp(path.join(tmpdir(), "remote-space-")));
  root = path.join(dir, "项目 'test' $(false)"); profiles = path.join(dir, "profiles.json");
  await mkdir(root);
  await writeFile(path.join(dir, "ssh"), '#!/bin/sh\nfor arg do last="$arg"; done\nexec /bin/sh -c "$last"\n', { mode: 0o755 });
  vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
  app = await buildApp({ disableAuth: true, remoteGitConfig: { hosts: [] }, remoteGitConfigPath: profiles });
});
afterEach(async () => { settings.gitDiscoveryTimeoutMs = discoveryTimeout; settings.remoteGitAllowRemoteManagement = remoteManagementDefault; await app.close(); vi.unstubAllEnvs(); await rm(dir, { force:true, recursive:true }); });

it("imports only literal aliases; guards local host CRUD, tests SSH without a repository and persists edits", async () => {
  const config = path.join(dir, "config");
  await writeFile(config, `Host hidden beta !excluded *.example
  HostName hidden.invalid
Host alpha beta
  HostName dev.invalid # comment
  Port=2222
  User reader
  IdentityFile "~/.ssh/project key"
  UserKnownHostsFile /srv/known_hosts
  ForwardAgent yes
  ProxyCommand false
  LocalCommand false
  Include ~/.ssh/extra
Match exec "false"
  HostName no.invalid
  Port 123
Host "delta" # comment
  User delta
Match all
  Port 123
Host *
  IdentityFile /not/allowed
`);
  expect(await sshAliases(config)).toEqual(["alpha", "beta", "delta"]);
  expect(resolveSshProfile("hidden", config)).toBeUndefined();
  expect(resolveSshProfile("alpha", config)).toEqual({ hostName: "dev.invalid", port: 2222, user: "reader", identityFile: "~/.ssh/project key", knownHostsFile: "/srv/known_hosts" });
  expect(resolveSshProfile("delta", config)).toEqual({ user: "delta" });
  await writeFile(config, 'Host bad\n  UserKnownHostsFile /tmp/%h\n');
  expect(() => resolveSshProfile("bad", config)).toThrow();
  const denied = await app.inject({ method:"POST", url:"/api/git/remote-hosts", headers: { ...headers, "x-forwarded-for":"10.0.0.1" }, payload:input() });
  expect(denied.statusCode).toBe(403);
  expect((await call("hosts", { ...input(), sshHost:"-invalid" })).statusCode).toBe(400);
  expect((await call("hosts", { ...input(), defaultPath: dir })).statusCode).toBe(403);
  const id = await createHost();
  expect((await call(`hosts/${id}/test`, undefined, "POST")).json().data.git).toContain("git version");
  expect((await call(`hosts/${id}`, { ...input(), name: "renamed", identityFile: "forbidden" }, "PUT")).statusCode).toBe(200);
  expect((await loadRemoteGitConfig(profiles)).hosts[0]).toMatchObject({ id, name: "renamed" });
  expect(await readFile(profiles, "utf8")).not.toContain("forbidden");
  expect((await call(`hosts/${id}`, undefined, "DELETE")).statusCode).toBe(200);
  expect((await loadRemoteGitConfig(profiles)).hosts).toEqual([]);
});

it("allows remote authenticated management only when explicitly enabled", async () => {
  await app.close();
  settings.remoteGitAllowRemoteManagement = true;
  app = await buildApp({ disableAuth: true, remoteGitConfig: { hosts: [] }, remoteGitConfigPath: profiles });
  const remoteHeaders = { ...headers, host: "workspace.example", "x-forwarded-for": "10.0.0.8" };
  const management = await app.inject({ method: "GET", url: "/api/git/remote-hosts/management", headers: remoteHeaders });
  expect(management.statusCode).toBe(200);
  expect(management.json().data.canManage).toBe(true);
  const created = await app.inject({ method: "POST", url: "/api/git/remote-hosts", headers: remoteHeaders, payload: input() });
  expect(created.statusCode).toBe(200);
  expect((await loadRemoteGitConfig(profiles)).hosts).toHaveLength(1);
});

it("confines reads to the selected directory, skips symlinks and blocks stale and cross-session workspaces", async () => {
  const hostId = await createHost();
  const folder = path.join(root,"empty"); await mkdir(folder);
  await writeFile(path.join(root,"other"), "sibling");
  await writeFile(path.join(folder,"a file.txt"),"text\n");
  await writeFile(path.join(folder,"binary"), Buffer.from([0,1,2]));
  await symlink(dir, path.join(folder,"escape"));
  await symlink(profiles, path.join(folder,"link"));
  expect((await call(`hosts/${hostId}/browse`,{path:root})).json().data.entries.map((x: {name:string})=>x.name)).toEqual(["empty"]);
  const space=(await call("workspaces/open",{hostId,path:folder})).json().data;
  expect(space.targets).toHaveLength(0);
  const url=`workspaces/${space.id}`;
  const tree=(await call(`${url}/tree`,{path:folder})).json().data;
  expect(tree.entries).toHaveLength(2);
  for (const file of ["../other", "link", "escape/profiles.json", ".git/config"]) expect((await call(`${url}/file`, { path:`${folder}/${file}` })).statusCode).toBe(403);
  expect((await call(`${url}/file`, { path:`${folder}/binary` })).json().data.binary).toBe(true);
  expect((await call(`${url}/tree`,{path:folder},"POST","two")).statusCode).toBe(404);
  await call(`hosts/${hostId}`, input(), "PUT");
  expect((await call(`${url}/tree`,{path:folder})).statusCode).toBe(404);
});

it("keeps out-of-root worktrees registry-only and rejects directories replaced by symlinks", async () => {
  const hostId = await createHost();
  const repo = path.join(root, "repo");
  const outside = path.join(dir, "outside");
  const linked = path.join(root, "linked");
  await mkdir(repo);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: repo });
  git("init", "-q");
  git("commit", "--allow-empty", "-qm", "first");
  git("worktree", "add", "-q", "--detach", outside);
  git("worktree", "add", "-q", "--detach", linked);
  const space = (await call("workspaces/open", { hostId, path: repo })).json().data;
  const registry = (await call(`workspaces/${space.id}/worktrees`)).json().data;
  const rows = registry.groups[0].worktrees;
  const status = async (path: string) => {
    const { worktreeId } = rows.find((row: { path: string }) => row.path === path);
    const url = `/api/git/remote/worktrees/${worktreeId}/status?targetId=${space.targets[0].id}`;
    return (await app.inject({ url, headers })).json().data;
  };
  expect(await status(outside)).toMatchObject({ outsideRoot: true, status: null, error: expect.stringContaining("仅显示") });
  await rm(linked, { recursive: true });
  await symlink(outside, linked);
  expect(await status(linked)).toMatchObject({ status: null, error: expect.any(String) });
}, 30000);

it("does not discover a linked worktree whose git common directory is outside rootPath", async () => {
  const hostId = await createHost();
  const outsideRepo = path.join(dir, "outside-repo");
  const linked = path.join(root, "linked-only");
  await mkdir(outsideRepo);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: outsideRepo });
  git("init", "-q");
  git("commit", "--allow-empty", "-qm", "first");
  git("worktree", "add", "-q", "--detach", linked);
  const space = (await call("workspaces/open", { hostId, path: root })).json().data;
  expect(space.targets).toEqual([]);
  expect(space.linked).toEqual([]);
  expect(space.skipped).toBe(1);
}, 30000);

it("discovers independent repositories once, aggregates linked worktrees and reads remote staged and working changes", async () => {
  const hostId = await createHost();
  const repo = path.join(root,"api");
  for (const name of ["api", "web"]) {
    const cwd = path.join(root,name); await mkdir(cwd);
    const git = (...args:string[]) => execFileSync("git",args,{ cwd });
    git("init","-q"); git("config","user.name","tester"); git("config","user.email","tester@example.invalid");
    await writeFile(path.join(cwd,"demo.txt"),"base\n"); git("add",".");git("commit","-qm","first");
    if (name === "api") git("worktree","add","-q","-b","test-linked",path.join(root,"a-linked"));
  }
  await writeFile(path.join(repo,"demo.txt"),"stage\n");execFileSync("git",["add","demo.txt"],{cwd:repo});await writeFile(path.join(repo,"demo.txt"),"disk\n");
  await writeFile(path.join(repo,"new.txt"),"new\n");
  const space=(await call("workspaces/open",{hostId,path:root})).json().data;
  expect(space.targets.map((r:{name:string})=>r.name).sort()).toEqual(["api", "web"]);
  expect(space.linked).toHaveLength(1);
  const url=`workspaces/${space.id}`;
  const reg=(await call(`${url}/worktrees`)).json().data;
  expect(reg.errors).toEqual([]);
  expect(reg.groups).toHaveLength(2);
  expect(reg.groups.flatMap((g:{worktrees:unknown[]})=>g.worktrees)).toHaveLength(3);
  expect((await call(`${url}/file`,{path:`${repo}/demo.txt`})).json().data.text).toBe("disk\n");
  const targetId=space.targets.find((r:{name:string})=>r.name==="api").id;
  const diff = async (scope:string, file="demo.txt") => (await app.inject({ url: `/api/git/remote/diff?targetId=${targetId}&scope=${scope}&path=${file}`, headers })).json().data.files[0];
  expect(await diff("staged")).toMatchObject({oldText:"base\n",newText:"stage\n"});
  expect(await diff("working")).toMatchObject({oldText:"stage\n",newText:"disk\n"});
  expect(await diff("working","new.txt")).toMatchObject({newText:"new\n"});
  const status=`/api/git/remote/status?targetId=${targetId}`;
  expect((await app.inject({url:status,headers:{"x-code-workspace-session":"two"}})).statusCode).toBe(404);
  await call(url,undefined,"DELETE");
  expect((await app.inject({url:status,headers})).statusCode).toBe(404);
}, 45000);
