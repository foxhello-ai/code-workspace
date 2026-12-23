// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "./api";
import { RemoteGitPanel } from "./RemoteGitPanel";

const host = { id: "test", sshHost: "alias", name: "Development", defaultPath: "/projects", rootPath: "/projects", repositories: [] };
const space = { id: "opened", path: host.rootPath, hostId: host.id, truncated: false, skipped: 0, linked: [],
  targets: ["api", "web"].map(name => ({ name, id: name, path: `/projects/${name}`, hostId: host.id })) };

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0, refetchOnWindowFocus: false } } });
  render(<QueryClientProvider client={client}><RemoteGitPanel logout={vi.fn()} busy={false}>本地目录</RemoteGitPanel></QueryClientProvider>);
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

it("does not auto-connect on the launcher, opens all repositories, closes and reopens a recent SSH directory", async () => {
  vi.spyOn(api, "remoteHosts").mockResolvedValue([host]);
  const open = vi.spyOn(api,"remoteOpen").mockResolvedValue(space);
  const close = vi.spyOn(api,"remoteClose").mockResolvedValue(null);
  const registry = vi.spyOn(api,"remoteRegistry").mockResolvedValue({ groups: [] });
  const graph = vi.spyOn(api,"remoteGraph").mockImplementation(() => new Promise(() => {}));
  vi.spyOn(api,"remoteRefs").mockResolvedValue([]);
  vi.spyOn(api,"remoteStatus").mockImplementation(() => new Promise(() => {}));
  mount();
  expect(api.remoteHosts).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("SSH 远程工作区"));
  await screen.findByRole("option", { name:/Development/ });
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "SSH 主机" }).value).toBe("");
  fireEvent.change(screen.getByLabelText("SSH 主机"), { target:{value:host.id} });
  expect(open).not.toHaveBeenCalled(); expect(registry).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("打开工作区"));
  await screen.findByRole("button", {name:"Worktree"});
  expect(open).toHaveBeenCalledWith("test", "/projects");
  expect(registry).toHaveBeenCalledWith(space.id);
  await waitFor(() => expect(graph).toHaveBeenCalledWith("api", 0, {scope:"all"}));
  fireEvent.click(screen.getByRole("button", {name:"web"}));
  await waitFor(() => expect(graph).toHaveBeenCalledWith("web", 0, {scope:"all"}));
  fireEvent.click(screen.getByText("关闭工作区"));
  expect(close).toHaveBeenCalledWith(space.id);
  fireEvent.click(await screen.findByText("projects"));
  await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(graph).toHaveBeenCalledTimes(3));
  expect(graph).toHaveBeenLastCalledWith("api", 0, {scope:"all"});
});

it("allows managing hosts on an empty installation without connecting to SSH", async () => {
  vi.spyOn(api,"remoteHosts").mockResolvedValue([]);
  const connect = vi.spyOn(api,"remoteOpen");
  mount(); fireEvent.click(screen.getByText("SSH 远程工作区"));
  await screen.findByText("请先添加 SSH 主机");
  expect(screen.getByRole("button", {name:"管理 SSH 主机"})).toBeTruthy();
  expect(connect).not.toHaveBeenCalled();
});
