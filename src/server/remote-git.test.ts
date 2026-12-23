import { afterEach, describe, expect, it, vi } from "vitest";
import { chmod, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { buildApp } from "./app.js";
import { config } from "./config.js";
import { runSshProtocol, shellQuoteForSsh, SshGitRunner } from "./infrastructure/git-runner.js";
import { loadRemoteGitConfig } from "./services/remote-git-manager.js";
import { remoteTargetId } from "./services/remote-git-source.js";

const remoteConfig = {
  hosts: [{ id: "dev-01", name: "开发机", sshHost: "dev.example.invalid", user: "dev", port: 2222, repositories: [{ name: "api", path: "/srv/my project/api" }] }]
};

describe("SSH remote Git", () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  it("quotes remote shell arguments without allowing command interpolation", () => {
    expect(shellQuoteForSsh("/srv/a path/$(touch p) 'x'")).toBe("'/srv/a path/$(touch p) '\\''x'\\''' ".trim());
  });

  it("rejects write commands before opening an SSH process", async () => {
    const runner = new SshGitRunner({ id: "h", sshHost: "example.invalid" }, "/repo");
    await expect(runner.run(["fetch"], { write: true })).rejects.toMatchObject({ code: "REMOTE_GIT_READ_ONLY", status: 403 });
  });

  it("disables forwarding, agent use, interactive sessions and multiplexing by default", async () => {
    const bin = await mkdtemp(path.join(os.tmpdir(), "remote-git-hardening-"));
    const previous = config.remoteGitSshControlPersistMs;
    try {
      vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
      vi.stubEnv("SSH_AUTH_SOCK", "sensitive");
      vi.stubEnv("SSH_AGENT_PID", "123");
      vi.stubEnv("SSH_ASKPASS", "sensitive");
      await writeFile(path.join(bin, "ssh"), '#!/bin/sh\n[ -z "$SSH_AUTH_SOCK$SSH_AGENT_PID$SSH_ASKPASS" ] || exit 1\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
      config.remoteGitSshControlPersistMs = 0;
      const args = (await new SshGitRunner({ id: "h", sshHost: "alias" }, "/repo").text(["status"])).split("\n");
      expect(args.slice(0, 2)).toEqual(["-F", "none"]);
      for (const option of ["StrictHostKeyChecking=yes", "Tunnel=no", "ForwardX11=no", "ForwardAgent=no", "ClearAllForwardings=yes", "RequestTTY=no", "PermitLocalCommand=no", "IdentityAgent=none", "IdentitiesOnly=yes", "ProxyCommand=none", "ProxyJump=none", "RemoteCommand=none"]) expect(args).toContain(option);
      expect(args).toContain("ControlMaster=no");
      expect(args).toContain("ControlPath=none");
    } finally {
      config.remoteGitSshControlPersistMs = previous;
      await rm(bin, { recursive: true, force: true });
    }
  });

  it("uses an argument-safe forced-command protocol for guarded hosts", async () => {
    const bin = await mkdtemp(path.join(os.tmpdir(), "remote-git-guard-"));
    try {
      await writeFile(path.join(bin, "ssh"), "#!/bin/sh\nprintf '%s\\n' \"$@\"\n", { mode: 0o755 });
      vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
      const host = { id: "guarded", sshHost: "alias", rootPath: "/srv/projects", forcedCommand: true };
      const args = (await runSshProtocol(host, "read", ["/srv/projects", "/srv/projects/a file.txt", "10"])).toString().split("\n");
      const command = args[args.indexOf("--") + 2];
      expect(command).toMatch(/^cw-remote-v1 [A-Za-z0-9_-]+$/);
      expect(command).not.toContain("a file.txt");
    } finally { await rm(bin, { recursive: true, force: true }); }
  });

  it("inherits the SSH alias port unless explicitly configured and keeps the control socket short", async () => {
    const bin = await mkdtemp(path.join(os.tmpdir(), "remote-git-args-"));
    const persist = config.remoteGitSshControlPersistMs;
    try {
      const file = path.join(bin, "targets.json");
      const host = { id: "alias", sshHost: "dev-alias", repositories: [{ path: "/repo" }] };
      await writeFile(file, JSON.stringify({ hosts: [host, remoteConfig.hosts[0]] }));
      await writeFile(path.join(bin, "ssh"), `#!/bin/sh\nprintf '%s\\n' "$@"\n`, { mode: 0o755 });
      vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
      vi.stubEnv("TMPDIR", path.join(bin, "long-directory-".repeat(8)));
      config.remoteGitSshControlPersistMs = 60_000;
      const { hosts } = await loadRemoteGitConfig(file);
      const args = (await new SshGitRunner(hosts[0], "/repo").text(["status"])).split("\n");
      expect(args).not.toContain("-p");
      expect(args[args.indexOf("--") + 1]).toBe("dev-alias");
      const socket = args.find(arg => arg.startsWith("ControlPath="))?.slice("ControlPath=".length);
      expect(socket).toMatch(/^\/tmp\/cw-ssh-\d+\/[a-f0-9]+-%C$/);
      const other = (await new SshGitRunner({ ...hosts[0], rootPath: "/other" }, "/other").text(["status"])).split("\n");
      expect(other).not.toContain(`ControlPath=${socket}`);
      const guarded = (await new SshGitRunner({ ...hosts[0], forcedCommand: true, rootPath: "/repo" }, "/repo").text(["status"])).split("\n");
      expect(guarded).toContain("ControlPath=none");
      // Allow space for the expanded hash and OpenSSH's temporary suffix on macOS.
      expect(Buffer.byteLength(socket!.replace("%C", "0".repeat(40))) + 17).toBeLessThan(104);
      config.remoteGitSshControlPersistMs = 0;
      const explicit = (await new SshGitRunner(hosts[1], "/repo").text(["status"])).split("\n");
      expect(explicit[explicit.indexOf("-p") + 1]).toBe("2222");
      expect(explicit).toContain("ControlPath=none");
      await writeFile(file, JSON.stringify({ hosts: [{ ...host, port: 65536 }] }));
      await expect(loadRemoteGitConfig(file)).rejects.toMatchObject({ code: "REMOTE_GIT_CONFIG_INVALID" });
    } finally {
      config.remoteGitSshControlPersistMs = persist;
      await rm(bin, { recursive: true, force: true });
    }
  });

  it("lists configured hosts and targets without requiring a local workspace", async () => {
    const app = await buildApp({ disableAuth: true, remoteGitConfig: remoteConfig });
    try {
      const hosts = await app.inject({ method: "GET", url: "/api/git/remote-hosts" });
      expect(hosts.statusCode).toBe(200);
      expect(hosts.json().data).toMatchObject([{ id: "dev-01", repositories: [{ id: remoteTargetId("dev-01", "/srv/my project/api"), path: "/srv/my project/api" }] }]);
      const targets = await app.inject({ method: "GET", url: "/api/git/remote-targets" });
      expect(targets.statusCode).toBe(200);
      expect(targets.json().data[0].hostId).toBe("dev-01");
      const unknown = await app.inject({ method: "GET", url: "/api/git/remote/status?targetId=unknown" });
      expect(unknown.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
  it.each([false, true])("runs graph, worktree, status and commit diff over SSH (guard: %s)", async forcedCommand => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "remote-git-fixture-")));
    const bin = await mkdtemp(path.join(os.tmpdir(), "remote-git-bin-"));
    const originalPath = process.env.PATH ?? "";
    try {
      execFileSync("git", ["init", "-q"], { cwd: root });
      execFileSync("git", ["config", "user.name", "Tester"], { cwd: root });
      execFileSync("git", ["config", "user.email", "tester@example.com"], { cwd: root });
      await writeFile(path.join(root, "README.md"), "remote\n");
      execFileSync("git", ["add", "README.md"], { cwd: root });
      execFileSync("git", ["commit", "-qm", "remote initial"], { cwd: root });
      const ssh = path.join(bin, "ssh");
      const execute = forcedCommand
        ? `export SSH_ORIGINAL_COMMAND="$last"\nexec /usr/bin/python3 -I "$CW_TEST_GUARD" "$CW_TEST_ROOT"`
        : 'exec /bin/sh -c "$last"';
      vi.stubEnv("CW_TEST_GUARD", path.resolve("scripts/code-workspace-ssh-guard.py"));
      vi.stubEnv("CW_TEST_ROOT", root);
      await writeFile(ssh, `#!/bin/sh\nfor arg do last="$arg"; done\n${execute}\n`, { mode: 0o755 });
      await chmod(ssh, 0o755);
      vi.stubEnv("PATH", `${bin}:${originalPath}`);
      const app = await buildApp({ disableAuth: true, remoteGitConfig: { hosts: [{ id: "local-ssh", sshHost: "mock", forcedCommand, rootPath: forcedCommand ? root : undefined, repositories: [{ path: root }] }] } });
      try {
        const target = remoteTargetId("local-ssh", root);
        const graph = await app.inject({ method: "GET", url: `/api/git/remote/graph?targetId=${target}` });
        expect(graph.statusCode, graph.body).toBe(200);
        expect(graph.json().data.items[0].subject).toBe("remote initial");
        const run = vi.spyOn(SshGitRunner.prototype, "run");
        const get = (suffix: string) => app.inject({ method: "GET", url: `/api/git/remote/${suffix}?targetId=${target}` });
        try {
          await get("graph");
          expect(run).not.toHaveBeenCalled();
          const registryUrl = `/api/git/remote/worktrees?view=registry&targetId=${target}`;
          const registry = (await app.inject({ method: "GET", url: registryUrl })).json().data;
          const main = registry.groups[0].worktrees[0];
          expect(main).toMatchObject({ current: true, status: null });
          expect(main.error).toBeUndefined();
          expect(run.mock.calls.some(([args]) => args[0] === "status")).toBe(false);
          run.mockClear();
          expect((await get("worktrees/not-registered/status")).statusCode).toBe(404);
          expect(run).not.toHaveBeenCalled();
          const detail = `worktrees/${main.worktreeId}/status`;
          const [first, second] = await Promise.all([get(detail), get(detail)]);
          expect(first.json().data.status.clean).toBe(true);
          expect(second.json().data).toEqual(first.json().data);
          expect(run.mock.calls.filter(([args]) => args[0] === "status")).toHaveLength(1);
          await writeFile(path.join(root, "README.md"), "changed\n");
          expect((await get(detail)).json().data.status.clean).toBe(true);
          const refreshed = await app.inject({ method: "POST", url: `/api/git/remote-targets/${target}/refresh` });
          expect(refreshed.statusCode).toBe(200);
          expect((await get(detail)).json().data.status.clean).toBe(false);
          expect(run.mock.calls.filter(([args]) => args[0] === "status")).toHaveLength(2);
        } finally { run.mockRestore(); }
        const worktrees = await app.inject({ method: "GET", url: `/api/git/remote/worktrees?targetId=${target}` });
        expect(worktrees.statusCode).toBe(200);
        expect(worktrees.json().data.groups[0].worktrees[0].current).toBe(true);
        const hash = graph.json().data.items[0].hash;
        const commit = await app.inject({ method: "GET", url: `/api/git/remote/commits/${hash}?targetId=${target}` });
        expect(commit.statusCode).toBe(200);
        expect(commit.json().data.subject).toBe("remote initial");
        const diff = await app.inject({ method: "GET", url: `/api/git/remote/diff/commits/${hash}?targetId=${target}&path=README.md` });
        expect(diff.statusCode).toBe(200);
        expect(diff.json().data.files).toMatchObject([{ path: "README.md", newText: "remote\n" }]);
      } finally { await app.close(); }
    } finally {
      vi.stubEnv("PATH", originalPath);
      await rm(root, { recursive: true, force: true });
      await rm(bin, { recursive: true, force: true });
    }
  }, 90000);

});
