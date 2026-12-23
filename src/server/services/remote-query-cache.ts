import { config } from "../config.js";

// One instance per SSH target. Never retain a rejected request or a large diff.
export class RemoteQueryCache {
  private entries = new Map<string, { promise: Promise<unknown>; expires: number; bytes: number }>();
  private bytes = 0;

  constructor(private ttl = config.remoteGitCacheMs, private maxEntries = 160, private maxBytes = 16 * 1024 * 1024) {}

  clear() {
    this.entries.clear();
    this.bytes = 0;
  }

  private remove(key: string) {
    this.bytes -= this.entries.get(key)?.bytes ?? 0;
    this.entries.delete(key);
  }

  read<T>(parts: readonly unknown[], load: () => Promise<T>, cacheable: (result: T) => boolean = () => true): Promise<T> {
    const key = JSON.stringify(parts);
    const existing = this.entries.get(key);
    if (existing && existing.expires > Date.now()) return existing.promise as Promise<T>;
    this.remove(key);
    const promise = load().then(result => {
      const entry = this.entries.get(key);
      // A manual refresh can replace an in-flight request.
      if (entry?.promise !== promise) return result;
      if (!(this.ttl > 0) || !cacheable(result)) { this.remove(key); return result; }
      const bytes = Buffer.byteLength(JSON.stringify(result));
      if (bytes > this.maxBytes) { this.remove(key); return result; }
      entry.expires = Date.now() + this.ttl;
      entry.bytes = bytes;
      this.bytes += bytes;
      while (this.bytes > this.maxBytes) this.remove(this.entries.keys().next().value!);
      return result;
    }).catch(error => {
      if (this.entries.get(key)?.promise === promise) this.remove(key);
      throw error;
    });
    this.entries.set(key, { promise, expires: Infinity, bytes: 0 });
    if (this.entries.size > this.maxEntries) this.remove(this.entries.keys().next().value!);
    return promise;
  }
}
