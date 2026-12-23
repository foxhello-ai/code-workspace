import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { WorktreeOverview, WorktreeStatus } from "../shared/contracts";
import { api } from "./api";

export function useRemoteWorktreeStatuses(targetId: string | undefined, registry: WorktreeOverview | undefined, active: boolean, selected?: string) {
  const client = useQueryClient();
  const batchSize = registry?.statusBatchSize ?? 0;
  const [batches, setBatches] = useState(1);
  const eligible = useMemo(() => registry?.groups.flatMap(g => g.worktrees)
    .filter(w => !w.bare && !w.missing && !w.status && !w.error) ?? [], [registry]);
  const [snapshot, setSnapshot] = useState<{ registry?: WorktreeOverview; rows: Map<string, WorktreeStatus> }>({ rows: new Map() });
  const rows = snapshot.registry === registry ? snapshot.rows : undefined;
  const scheduled = eligible.slice(0, batches * batchSize);
  const priority = eligible.find(w => w.worktreeId === selected);
  if (priority && !scheduled.includes(priority)) scheduled.push(priority);
  const pending = scheduled.filter(w => !rows?.has(w.worktreeId));
  const remaining = eligible.length - pending.length - (rows?.size ?? 0);

  useEffect(() => {
    if (!active || !targetId || !registry || registry.statusBatchSize === undefined) return;
    let stopped = false;
    async function load(w: WorktreeStatus) {
      const id = w.worktreeId;
      const result = await client.fetchQuery({
        queryKey: ["git", "remote", targetId, "worktree", id, w.head, w.branch],
        queryFn: () => api.remoteWorktreeStatus(w.remoteTargetId ?? targetId!, id),
        staleTime: 15_000, retry: false
      }).catch(() => ({ ...w, error: "状态读取失败，请刷新重试" }));
      if (!stopped) setSnapshot(prev => ({ registry, rows: new Map(prev.registry === registry ? prev.rows : []).set(id, result) }));
    }
    // The selected row need not wait behind background reads. fetchQuery shares any in-flight read.
    const queue = eligible.slice(0, batches * batchSize).filter(w => w !== priority && !rows?.has(w.worktreeId));
    if (priority && !rows?.has(priority.worktreeId)) void load(priority);
    async function worker() {
      while (!stopped && queue.length) await load(queue.shift()!);
    }
    for (let i = 0; i < 4; i++) void worker();
    return () => { stopped = true; };
  }, [active, targetId, registry, eligible, priority, batches, batchSize, client]);

  const groups = registry?.groups.map(group => ({ ...group, worktrees: group.worktrees.map(w => rows?.get(w.worktreeId) ?? w) }));
  return { groups, pending: new Set(pending.map(w => w.worktreeId)), remaining, total: eligible.length,
    completed: rows?.size ?? 0, loadMore: () => setBatches(n => n + 1) };
}
