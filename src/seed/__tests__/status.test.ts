import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSyncStateManager, type IKeyValueStore, SqliteStore } from "../../store/index.js";
import { readCacheStatus } from "../status.js";

describe("readCacheStatus", () => {
  it("reports vectors as 0 when sqlite-vec is available and vec_items is empty", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rodocs-status-"));
    const store = new SqliteStore({ cacheDir: dir });
    await store.open();
    try {
      const syncManager = createSyncStateManager(store);
      const snapshot = await readCacheStatus(store, syncManager, ["docs", "fastflags"]);
      expect(snapshot.sqliteVecAvailable).toBe(true);
      expect(snapshot.sources.find((s) => s.source === "docs")?.vectors).toBe(0);
      expect(snapshot.sources.find((s) => s.source === "fastflags")?.vectors).toBe(0);
    } finally {
      await store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reports vectors as null when sqlite-vec is unavailable", async () => {
    const store: IKeyValueStore = {
      getPath: () => "/tmp/store.db",
      get: async () => null,
      put: async () => {},
      del: async () => {},
      keys: async () => [],
      countByPrefix: async () => 0,
      clear: async () => {},
      open: async () => {},
      close: async () => undefined,
      isOpen: () => true,
    };
    const syncManager = createSyncStateManager(store);
    const snapshot = await readCacheStatus(store, syncManager, ["docs"]);
    expect(snapshot.sqliteVecAvailable).toBe(false);
    expect(snapshot.sources[0]?.vectors).toBeNull();
  });
});
