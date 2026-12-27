import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export interface PiCompactionInternals {
  prepareCompaction(entries: unknown[], settings: {
    enabled: boolean;
    reserveTokens: number;
    keepRecentTokens: number;
  }): unknown;
}

let cachedInternals: Promise<PiCompactionInternals | undefined> | undefined;

/** Resolve Pi's own preparation logic so the guard cannot abort a non-compactable run. */
export function loadPiCompactionInternals(): Promise<PiCompactionInternals | undefined> {
  if (!cachedInternals) {
    const load = (async () => {
      // Host aliases/virtual modules work even when the managed npm tree has no SDK.
      const { getPackageDir } = await import("@earendil-works/pi-coding-agent");
      const root = getPackageDir();
      const file = join(root, "dist", "core", "compaction", "compaction.js");
      // Bolt 将压缩逻辑编进宿主，没有独立模块时由 compact() 自己校验。
      if (!existsSync(file) && existsSync(join(root, "pi-bolt.txt"))) return undefined;
      const module = await import(pathToFileURL(file).href);
      if (typeof module.prepareCompaction !== "function") {
        throw new Error("Pi prepareCompaction() is unavailable");
      }
      return { prepareCompaction: module.prepareCompaction };
    })();
    // A rejected load must not poison the cache: a transient resolution failure
    // (bundled runtime, package path change) would otherwise disable mid-turn
    // compaction for the whole process. Clear the cache so the next call retries.
    cachedInternals = load.catch((error) => {
      cachedInternals = undefined;
      throw error;
    });
  }
  return cachedInternals;
}
