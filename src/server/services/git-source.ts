import type { GitRepositoryGroup, GitRepositoryInfo, GitWorktree, WorkspaceInfo } from "../../shared/contracts.js";
import type { GitCommandRunner } from "../infrastructure/git-runner.js";

export interface GitRepositorySource {
  get(): { info: WorkspaceInfo };
  getRepository(repositoryId?: string): { context: unknown; repository: GitRepositoryInfo; runner: GitCommandRunner };
  getGroup(groupId?: string): { group: GitRepositoryGroup; repository: GitRepositoryInfo; runner: GitCommandRunner };
  refreshGroups(): Promise<GitRepositoryGroup[]>;
  refreshGitInfo(): Promise<WorkspaceInfo>;
  readWorktreeFile?(path: string): Promise<Buffer>;
  runnerForWorktree(worktree: GitWorktree): GitCommandRunner;
}
