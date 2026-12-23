// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { GitCommitDetail, GitGraphCommit, GitHistoryPage, GitRepositoryInfo, WorktreeOverview, WorktreeStatus } from "../shared/contracts";
import { HistoryPanel, WorktreePanel } from "./GitPanels";
import { api } from "./api";

const repository: GitRepositoryInfo = { id: "repo", repositoryGroupId: "group", worktreeId: "main", commonDir: "/repo/.git", name: "repo", workspacePath: "repo", repositoryRoot: "/repo", branch: "trunk", head: "a".repeat(40), detached: false, current: true, discoveryDepth: 1 };
const commit = (hash: string, subject: string, local = true, remote = true): GitGraphCommit => ({ hash: hash.repeat(40), shortHash: hash.repeat(8), parents: [], subject, authorName: "Tester", authorEmail: "test@example.com", authoredAt: "2026-10-22T00:00:00Z", committedAt: "2026-10-22T00:00:00Z", decorations: [], inCurrentHistory: local, inRemoteHistory: remote });
const page = (items: GitGraphCommit[], extra: Partial<GitHistoryPage> = {}): GitHistoryPage => ({ items, nextCursor: null, head: repository.head, graphRevision: "v1", scope: "all", total: items.length, shallow: false, comparison: { upstream: "refs/remotes/origin/trunk", ahead: 1, behind: 2 }, ...extra });
const worktree = (id: string, clean: boolean | null, main = false): WorktreeStatus => ({ worktreeId: id, repositoryGroupId: id, path: `/workspace/${id}`, workspacePath: id, head: repository.head, branch: "trunk", main, current: main, inWorkspace: true, missing: false, bare: false, readAt: "2026-10-22T00:00:00Z", status: clean === null ? null : { repositoryId: id, revision: 1, branch: "trunk", head: repository.head, detached: false, clean, files: clean ? [] : [{ path: "a.txt", indexStatus: ".", worktreeStatus: "M", categories: ["unstaged"] }], counts: { conflicted: 0, staged: 0, unstaged: clean ? 0 : 1, untracked: 0 } }, upstream: null, unpublished: null, defaultBranch: null, defaultRelation: "unknown", syncNote: "本地快照" });
const group = (name: string, worktrees: WorktreeStatus[], url = `https://example.com/${name}.git`): WorktreeOverview["groups"][number] => ({ name, repositoryGroupId: name, commonDir: `/${name}/.git`, worktrees, truncated: false, changedFileCount: 0, unknownCount: 0, remote: { primaryName: "origin", primaryUrl: url, remotes: [{ name: "origin", fetchUrls: [url], pushUrls: [url] }] } });

function mount(children: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0, refetchOnWindowFocus: false } } });
  return render(children, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
}
beforeEach(() => {
  vi.spyOn(api, "sync").mockResolvedValue(null);
  vi.spyOn(api, "refs").mockResolvedValue([]);
  vi.spyOn(api, "commit").mockImplementation(async hash => ({ ...commit("a", "Selected commit"), hash, body: "", committerName: "Tester", committerEmail: "test@example.com", files: [], additions: 0, deletions: 0 } satisfies GitCommitDetail));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("WT-09/10: counts globally, sorts across repositories and opens details only on request", async () => {
  vi.spyOn(api, "worktrees").mockResolvedValue({ groups: [group("A", [worktree("clean", true, true), worktree("unknown", null)]), group("Z", [worktree("dirty", false)])] });
  mount(<WorktreePanel onNavigate={vi.fn()}/>);
  await screen.findByRole("row", { name: /dirty · 有修改/ });
  const rows = screen.getAllByRole("row").filter(row => row.hasAttribute("data-worktree"));
  expect(rows.map(r => r.getAttribute("data-state"))).toEqual(["dirty", "clean", "unknown"]);
  expect(screen.queryByLabelText("Worktree 详情")).toBeNull();
  const stats = screen.getByLabelText("Worktree 全局统计");
  expect(within(stats).getByRole("button", { name: "全部 Worktree 3" })).toBeTruthy();
  expect(within(stats).getByRole("button", { name: "有修改 1" })).toBeTruthy();
  expect(within(stats).getByRole("button", { name: "干净 1" })).toBeTruthy();
  expect(within(stats).getByRole("button", { name: "未知 1" })).toBeTruthy();
  expect(within(rows[1]).getByText("主工作区")).toBeTruthy();
  fireEvent.click(rows[0]);
  expect(screen.getByLabelText("Worktree 详情")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "关闭 Worktree 详情" }));
  expect(screen.queryByLabelText("Worktree 详情")).toBeNull();
  fireEvent.change(screen.getByLabelText("Worktree 文件状态筛选"), { target: { value: "unknown" } });
  expect(screen.getAllByRole("row")).toHaveLength(2);
  expect(within(stats).getByRole("button", { name: "全部 Worktree 3" })).toBeTruthy();
});

it("WT-11: groups by visible Git address while keeping independent bases, totals and scoped details", async () => {
  const sharedUrl = "git@example.com:team/shared.git";
  const first = group("clone-A", [worktree("clean-A", true, true), worktree("dirty-A", false)], sharedUrl);
  first.remote.remotes.push({ name: "upstream", fetchUrls: ["https://example.com/upstream.git"], pushUrls: ["https://push.example.com/upstream.git"] });
  vi.spyOn(api, "worktrees").mockResolvedValue({ groups: [first, group("clone-B", [worktree("clean-B", true, true)], sharedUrl), group("other", [worktree("unknown", null)])] });
  mount(<WorktreePanel onNavigate={vi.fn()}/>);
  const shared = await screen.findByRole("region", { name: `Git 地址：${sharedUrl}` });
  expect(screen.getAllByRole("region", { name: /^Git 地址：/ })).toHaveLength(2);
  expect(within(shared).getAllByRole("region", { name: /^本地仓库：/ })).toHaveLength(2);
  expect(within(shared).getAllByRole("row").filter(row => row.hasAttribute("data-worktree")).map(row => row.getAttribute("data-worktree"))).toEqual(["dirty-A", "clean-A", "clean-B"]);
  expect(within(shared).getByText("2 个本地仓库 · 3 个 Worktree · 修改 1 / 干净 2 / 未知 0")).toBeTruthy();
  expect(within(screen.getByLabelText("Worktree 全局统计")).getByRole("button", { name: "全部 Worktree 4" })).toBeTruthy();
  fireEvent.click(within(shared).getByText("远程信息"));
  fireEvent.click(within(shared).getByText("其他 Git 地址 · 2 个"));
  expect(within(shared).getByText("https://push.example.com/upstream.git")).toBeTruthy();
  fireEvent.click(within(shared).getByRole("row", { name: /clean-B · 文件干净/ }));
  expect(within(screen.getByLabelText("Worktree 详情")).getByText("/clone-B/.git")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Worktree 文件状态筛选"), { target: { value: "unknown" } });
  expect(screen.queryByRole("region", { name: `Git 地址：${sharedUrl}` })).toBeNull();
  expect(within(screen.getByLabelText("Worktree 全局统计")).getByRole("button", { name: "全部 Worktree 4" })).toBeTruthy();
});

it("GG-07/08: fullscreen and Escape preserve pagination, selection and matching graph/list HEAD markers", async () => {
  const local = commit("a", "Local commit", true, false), remote = commit("b", "Remote commit", false, true);
  vi.spyOn(api, "graph").mockImplementation(async cursor => cursor ? page([remote], { total: 2 }) : page([local], { total: 2, nextCursor: 1 }));
  mount(<HistoryPanel repository={repository} onDiff={vi.fn()} onWorktree={vi.fn()}/>);
  await screen.findByText("Local commit");
  fireEvent.click(screen.getByRole("button", { name: "加载更多提交" }));
  await screen.findByText("Remote commit");
  fireEvent.click(screen.getByRole("button", { name: /Remote commit/ }));
  fireEvent.click(screen.getByRole("button", { name: "全屏查看 Git 历史" }));
  expect(screen.getByLabelText("Git 历史面板").classList.contains("history-fullscreen")).toBe(true);
  expect(document.querySelector(`[data-commit="${remote.hash}"]`)?.classList.contains("selected")).toBe(true);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.getByLabelText("Git 历史面板").classList.contains("history-fullscreen")).toBe(false);
  expect(screen.getByText("已加载 2 / 2 · 0 条待加载")).toBeTruthy();
  expect(document.querySelector(`[data-commit="${local.hash}"]`)?.classList.contains("local-head")).toBe(true);
  fireEvent.click(screen.getByTitle("线性列表"));
  const head = document.querySelector<HTMLElement>(`[data-commit="${local.hash}"]`)!;
  expect(within(head).getByText("当前本地 HEAD")).toBeTruthy();
  expect(within(head).getByText("本地独有")).toBeTruthy();
});

it("GG-08: locating an unloaded local HEAD switches to current history instead of selecting a remote tip", async () => {
  vi.spyOn(api, "graph").mockImplementation(async (_cursor, _repo, options) => options?.scope === "current" ? page([commit("a", "Current HEAD", true, false)], { scope: "current" }) : page([commit("b", "Remote tip", false, true)]));
  mount(<HistoryPanel repository={repository} onDiff={vi.fn()} onWorktree={vi.fn()}/>);
  await screen.findByText("Remote tip");
  fireEvent.click(screen.getByRole("button", { name: "定位" }));
  await screen.findByText("Current HEAD");
  await waitFor(() => expect((screen.getByLabelText("历史范围") as HTMLSelectElement).value).toBe("current"));
  expect(document.querySelector(`[data-commit="${repository.head}"]`)?.classList.contains("selected")).toBe(true);
});

it("locates an unloaded Worktree HEAD when opening history directly", async () => {
  vi.spyOn(api, "graph").mockImplementation(async (_cursor, _repo, options) => options?.scope === "current" ? page([commit("a", "Worktree HEAD")], { scope: "current" }) : page([commit("b", "Other branch")]));
  mount(<HistoryPanel repository={repository} focusHash={repository.head!} focusRequest={1} onWorktree={vi.fn()}/>);
  await screen.findByText("Worktree HEAD");
  expect((screen.getByLabelText("历史范围") as HTMLSelectElement).value).toBe("current");
  expect(document.querySelector(`[data-commit="${repository.head}"]`)?.classList.contains("selected")).toBe(true);
});

it("repeated navigation to the same Worktree reselects its commit after manual browsing", async () => {
  const first = commit("a", "Worktree HEAD"), second = commit("b", "Another commit");
  vi.spyOn(api, "graph").mockResolvedValue(page([first, second]));
  const props = { repository, focusHash: first.hash, onWorktree: vi.fn() };
  const view = mount(<HistoryPanel {...props} focusRequest={1}/>);
  fireEvent.click(await screen.findByRole("button", { name: /Another commit/ }));
  expect(document.querySelector(`[data-commit="${second.hash}"]`)?.classList.contains("selected")).toBe(true);
  view.rerender(<HistoryPanel {...props} focusRequest={2}/>);
  await waitFor(() => expect(document.querySelector(`[data-commit="${first.hash}"]`)?.classList.contains("selected")).toBe(true));
  expect((screen.getByLabelText("历史范围") as HTMLSelectElement).value).toBe("all");
});

it("locates an external Worktree through its branch without using the representative repository HEAD", async () => {
  const external = commit("c", "External Worktree HEAD");
  vi.mocked(api.refs).mockResolvedValue([{ name: "topic", fullName: "refs/heads/topic", kind: "local" }]);
  vi.spyOn(api, "graph").mockImplementation(async (_cursor, _repo, options) => options?.ref === "refs/heads/topic" ? page([external], { scope: "ref" }) : page([commit("b", "Other branch")]));
  mount(<HistoryPanel repository={repository} focusHash={external.hash} focusRef="refs/heads/topic" onWorktree={vi.fn()}/>);
  await screen.findByText("External Worktree HEAD");
  expect((screen.getByLabelText("指定引用") as HTMLSelectElement).value).toBe("refs/heads/topic");
  expect(document.querySelector(`[data-commit="${external.hash}"]`)?.classList.contains("selected")).toBe(true);
});

it("combines repository scope and search while keeping global counts and restoring requested details", async () => {
  vi.spyOn(api, "worktrees").mockResolvedValue({ groups: [group("A", [worktree("dirty-A", false)]), group("B", [worktree("clean-B", true)])] });
  const props = { onNavigate: vi.fn(), focusWorktree: "dirty-A" };
  const view = mount(<WorktreePanel {...props} focusRequest={1}/>);
  await screen.findByRole("row", { name: /dirty-A · 有修改/ });
  fireEvent.change(screen.getByLabelText("筛选仓库"), { target: { value: "base:B" } });
  fireEvent.change(screen.getByLabelText("搜索目录或分支"), { target: { value: "clean-B" } });
  expect(document.querySelectorAll("[data-worktree]")).toHaveLength(1);
  expect(within(screen.getByLabelText("Worktree 全局统计")).getByRole("button", { name: "全部 Worktree 2" })).toBeTruthy();
  view.rerender(<WorktreePanel {...props} focusRequest={2}/>);
  expect((screen.getByLabelText("搜索目录或分支") as HTMLInputElement).value).toBe("");
  expect((screen.getByLabelText("筛选仓库") as HTMLSelectElement).value).toBe("all");
  expect(document.querySelector("[data-worktree].selected")?.getAttribute("data-worktree")).toBe("dirty-A");
});

it("opens cleanup as a read-only dialog and restores the selected detail and focus on Escape", async () => {
  const selected = worktree("dirty", false);
  vi.spyOn(api, "worktrees").mockResolvedValue({ groups: [group("repo", [selected])] });
  vi.spyOn(api, "removalPreview").mockResolvedValue({ worktree: selected, token: "preview", allowed: false, reasons: ["工作目录存在未提交修改"], warnings: [], ignoredCount: 0, unsavedCount: 0, otherSessionCount: 0, branchPreserved: "trunk" });
  mount(<WorktreePanel onNavigate={vi.fn()}/>);
  fireEvent.click(await screen.findByRole("row", { name: /dirty · 有修改/ }));
  const trigger = screen.getByRole("button", { name: "清理预览" });
  trigger.focus(); fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText("工作目录存在未提交修改");
  expect(within(dialog).queryByRole("button", { name: /删除|移除/ })).toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(document.querySelector("[data-worktree].selected")?.getAttribute("data-worktree")).toBe("dirty");
});

it("reads remote history and commit detail through the SSH target APIs", async () => {
  const remoteCommit = commit("b", "remote commit");
  vi.spyOn(api, "remoteRefs").mockResolvedValue([]);
  vi.spyOn(api, "remoteGraph").mockResolvedValue(page([remoteCommit]));
  vi.spyOn(api, "remoteCommit").mockResolvedValue({ ...remoteCommit, body: "remote body", committerName: "Tester", committerEmail: "test@example.com", files: [], additions: 0, deletions: 0 });
  mount(<HistoryPanel repository={repository} source="remote" targetId="target-1" onWorktree={vi.fn()}/>);
  await screen.findByText("remote commit");
  expect(api.remoteGraph).toHaveBeenCalledWith("target-1", 0, { scope: "all" });
  await waitFor(() => expect(api.remoteCommit).toHaveBeenCalledWith("target-1", remoteCommit.hash));
  expect(screen.getByText("remote body")).toBeTruthy();
});

it("renders remote worktrees as SSH read-only and hides local cleanup actions", async () => {
  const remote = worktree("remote-wt", true, true);
  vi.spyOn(api, "remoteWorktrees").mockResolvedValue({ groups: [group("remote", [remote]) ] });
  mount(<WorktreePanel source="remote" targetId="target-1" onNavigate={vi.fn()}/>);
  const row = await screen.findByRole("row", { name: /remote-wt/ });
  fireEvent.click(row);
  expect(screen.getByText("SSH 只读：不提供清理预览、文件跳转或本地路径操作。")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /清理预览/ })).toBeNull();
  expect(api.remoteWorktrees).toHaveBeenCalledWith("target-1");
});

it("shows the SSH registry before status, prioritizes a deferred row and skips missing directories", async () => {
  const first = worktree("first", null, true), later = worktree("later", null);
  const missing = { ...worktree("missing", null), missing: true, error: "目录缺失" };
  vi.spyOn(api, "remoteWorktrees").mockResolvedValue({ statusBatchSize: 1, groups: [group("remote", [missing, first, later])] });
  let finish!: (value: WorktreeStatus) => void;
  const reads = vi.spyOn(api, "remoteWorktreeStatus").mockImplementation(async (_, id) => id === "first" ? new Promise<WorktreeStatus>(resolve => { finish = resolve; }) : worktree(id, false));
  mount(<WorktreePanel source="remote" targetId="ssh" onNavigate={vi.fn()}/>);
  const deferred = await screen.findByRole("row", { name: /later/ });
  expect(within(deferred).getByText("待查看")).toBeTruthy();
  await waitFor(() => expect(reads).toHaveBeenCalledWith("ssh", "first"));
  expect(reads).toHaveBeenCalledTimes(1);
  fireEvent.click(deferred);
  await screen.findByRole("row", { name: /later · 有修改/ });
  finish(worktree("first", true, true));
  await screen.findByText("状态已检查 2 / 2");
  expect(reads).toHaveBeenCalledTimes(2);
  expect(screen.getByLabelText("Worktree 详情")).toBeTruthy();
  expect(screen.queryByText(/继续读取/)).toBeNull();
});

it("filters the graph by full ref without checkout, selects the tip and locates its exact Worktree", async () => {
  const tip = commit("c", "Topic tip"), base = commit("a", "Base");
  const tree = { ...worktree("topic-wt", true), branch: "feat/topic", head: tip.hash };
  const sidebar = document.createElement("div"), onWorktree = vi.fn();
  const checkout = vi.spyOn(api, "switchBranch");
  const names = ["refs/heads/feat/topic", "refs/remotes/origin/feat/topic", "refs/tags/feat/topic"];
  vi.mocked(api.refs).mockResolvedValue(names.map(fullName => ({ fullName, name: fullName.split("/").slice(2).join("/"), kind: "ref" })));
  const graph = vi.spyOn(api, "graph").mockImplementation(async (_, __, options) => options?.scope === "ref"
    ? page([tip, base], { scope: "ref" }) : page([base, tip]));
  mount(<HistoryPanel repository={repository} graphSidebar={sidebar} worktrees={[tree]} onWorktree={onWorktree}/>);
  const nav = within(sidebar);
  await screen.findByText("Base");
  expect(graph).toHaveBeenCalledWith(0, "repo", { scope: "all" });
  for (const [index, name] of names.entries()) {
    const buttons = nav.getAllByTitle(`查看历史：${name.split("/").slice(2).join("/")}`);
    fireEvent.click(buttons[index === 2 ? 1 : 0]);
    await waitFor(() => expect(graph).toHaveBeenLastCalledWith(0, "repo", { scope: "ref", ref: name }));
    await waitFor(() => expect(document.querySelector(".graph-commit.selected")?.getAttribute("data-commit")).toBe(tip.hash));
    if (index === 0) {
      fireEvent.click(screen.getByRole("button", { name: "查看目录" }));
      expect(onWorktree).toHaveBeenCalledWith(tree.worktreeId);
    }
  }
  fireEvent.change(nav.getByLabelText("搜索引用或目录"), { target: { value: "origin" } });
  expect(nav.queryByTitle("查看历史：feat/topic")).toBeNull();
  expect(nav.getByTitle("查看历史：origin/feat/topic")).toBeTruthy();
  fireEvent.click(nav.getByText("全部提交"));
  await waitFor(() => expect(graph).toHaveBeenLastCalledWith(0, "repo", { scope: "all" }));
  expect(checkout).not.toHaveBeenCalled();
});
