import { afterEach, expect, it, vi } from "vitest";
import { RemoteQueryCache } from "./services/remote-query-cache.js";

afterEach(() => vi.useRealTimers());

it("coalesces in-flight reads and expires completed results per target and key", async () => {
  vi.useFakeTimers();
  const cache = new RemoteQueryCache(100);
  const load = vi.fn(async () => 1);
  await Promise.all([cache.read(["refs"], load), cache.read(["refs"], load)]);
  await cache.read(["refs"], load);
  expect(load).toHaveBeenCalledTimes(1);
  await cache.read(["graph", "main"], load);
  await new RemoteQueryCache(100).read(["refs"], load);
  vi.advanceTimersByTime(101);
  await cache.read(["refs"], load);
  expect(load).toHaveBeenCalledTimes(4);
});

it("does not retain errors, partial results, oversized payloads or invalidated reads", async () => {
  const cache = new RemoteQueryCache(1000, 2, 16);
  const key = ["graph"];
  await expect(cache.read(key, async () => { throw new Error("offline"); })).rejects.toThrow("offline");
  await cache.read(key, async () => "error", () => false);
  await cache.read(key, async () => "x".repeat(32));
  let resolve!: (value: string) => void;
  const stale = cache.read(key, () => new Promise<string>(done => { resolve = done; }));
  cache.clear();
  await cache.read(key, async () => "fresh");
  resolve("stale");
  await stale;
  expect(await cache.read(key, async () => "miss")).toBe("fresh");
  await cache.read([1], async () => 1);
  await cache.read([2], async () => 2);
  expect(await cache.read(key, async () => "evicted")).toBe("evicted");
});
