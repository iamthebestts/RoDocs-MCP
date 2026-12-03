import { createHash } from "node:crypto";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fsState = vi.hoisted(() => {
  const state = {
    mkdir: vi.fn(),
    readFile: vi.fn(),
    rename: vi.fn(),
    unlink: vi.fn(),
    writeFile: vi.fn(),
    homedir: vi.fn(() => "C:/Users/test"),
    getEngineVersionHash: vi.fn(() => "engine-hash"),
  };

  return state;
});

vi.mock("node:fs/promises", () => ({
  mkdir: fsState.mkdir,
  readFile: fsState.readFile,
  rename: fsState.rename,
  unlink: fsState.unlink,
  writeFile: fsState.writeFile,
}));

vi.mock("node:os", () => ({
  homedir: fsState.homedir,
}));

vi.mock("../fetch.js", () => ({
  getEngineVersionHash: fsState.getEngineVersionHash,
}));

import { _setLogEventSinkForTesting, type LogEvent } from "../../utils/logger.js";
import { DiskCache } from "../disk-cache.js";

function cacheDir(): string {
  return join("C:/Users/test", ".cache", "rodocsmcp");
}

function cachePath(topic: string, namespace = ""): string {
  const payload = namespace ? `${namespace}:${topic}:engine-hash` : `${topic}:engine-hash`;
  const key = createHash("sha256").update(payload).digest("hex");
  return join(cacheDir(), `${key}.json`);
}

describe("DiskCache", () => {
  let captured: LogEvent[];
  const originalCacheDir = process.env.RODOCS_CACHE_DIR;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    delete process.env.RODOCS_CACHE_DIR;
    fsState.rename.mockResolvedValue(undefined);
    fsState.unlink.mockResolvedValue(undefined);
    captured = [];
    _setLogEventSinkForTesting((e) => captured.push(e));
  });

  afterEach(() => {
    if (originalCacheDir === undefined) {
      delete process.env.RODOCS_CACHE_DIR;
    } else {
      process.env.RODOCS_CACHE_DIR = originalCacheDir;
    }
    _setLogEventSinkForTesting(null);
    vi.useRealTimers();
  });

  it("reads cached entries from disk", async () => {
    const cache = new DiskCache<{ name: string }>();
    const entry = {
      value: { name: "DataStoreService" },
      expiresAt: Date.now() + 1000,
    };

    fsState.readFile.mockResolvedValue(JSON.stringify(entry));

    await expect(cache.get("DataStoreService")).resolves.toEqual(entry.value);
    expect(fsState.readFile).toHaveBeenCalledWith(cachePath("DataStoreService"), "utf-8");
  });

  it("returns undefined when reading fails", async () => {
    const cache = new DiskCache<{ name: string }>();

    fsState.readFile.mockRejectedValue(new Error("missing"));

    await expect(cache.get("DataStoreService")).resolves.toBeUndefined();
  });

  it("removes expired entries", async () => {
    const cache = new DiskCache<{ name: string }>();
    const entry = {
      value: { name: "DataStoreService" },
      expiresAt: Date.now() - 1,
    };

    fsState.readFile.mockResolvedValue(JSON.stringify(entry));

    await expect(cache.get("DataStoreService")).resolves.toBeUndefined();
    expect(fsState.unlink).toHaveBeenCalledWith(cachePath("DataStoreService"));
  });

  it("creates the cache directory and writes entries atomically via temp file + rename", async () => {
    const cache = new DiskCache<{ name: string }>();

    fsState.mkdir.mockResolvedValue(undefined);
    fsState.writeFile.mockResolvedValue(undefined);

    await expect(
      cache.set("DataStoreService", { name: "DataStoreService" }),
    ).resolves.toBeUndefined();

    expect(fsState.mkdir).toHaveBeenCalledWith(cacheDir(), { recursive: true });
    expect(fsState.writeFile).toHaveBeenCalledTimes(1);
    expect(fsState.rename).toHaveBeenCalledTimes(1);

    const [tmpPath, raw, encoding] = fsState.writeFile.mock.calls[0] ?? [];
    const expectedPath = cachePath("DataStoreService");
    expect(String(tmpPath).startsWith(`${expectedPath}.${process.pid}.`)).toBe(true);
    expect(String(tmpPath).endsWith(".tmp")).toBe(true);
    expect(encoding).toBe("utf-8");
    expect(fsState.rename).toHaveBeenCalledWith(tmpPath, expectedPath);

    const parsed = JSON.parse(String(raw));
    expect(parsed.value).toEqual({ name: "DataStoreService" });
    expect(parsed.expiresAt).toBe(Date.now() + 24 * 60 * 60 * 1000);
  });

  it("cleans up temp file and swallows io failures when write or rename fails", async () => {
    const cache = new DiskCache<{ name: string }>();

    fsState.mkdir.mockResolvedValue(undefined);
    fsState.writeFile.mockResolvedValue(undefined);
    fsState.rename.mockRejectedValueOnce(new Error("rename locked"));

    await expect(
      cache.set("DataStoreService", { name: "DataStoreService" }),
    ).resolves.toBeUndefined();
    const [tmpPath] = fsState.writeFile.mock.calls[0] ?? [];
    expect(fsState.unlink).toHaveBeenCalledWith(tmpPath);
  });

  it("isolates keys when a namespace is configured", async () => {
    const cache = new DiskCache<{ code: string }>("samples");
    fsState.mkdir.mockResolvedValue(undefined);
    fsState.writeFile.mockResolvedValue(undefined);

    await cache.set("TweenService", { code: "print(1)" });
    const expectedPath = cachePath("TweenService", "samples");
    expect(fsState.rename).toHaveBeenCalledWith(expect.any(String), expectedPath);
  });

  it("respects RODOCS_CACHE_DIR environment override", async () => {
    const customDir = "D:/custom-rodocs-cache";
    process.env.RODOCS_CACHE_DIR = customDir;
    const cache = new DiskCache<{ name: string }>();
    const key = createHash("sha256").update("Actor:engine-hash").digest("hex");
    const expectedPath = join(customDir, `${key}.json`);

    fsState.mkdir.mockResolvedValue(undefined);
    fsState.writeFile.mockResolvedValue(undefined);
    await cache.set("Actor", { name: "Actor" });
    expect(fsState.mkdir).toHaveBeenCalledWith(customDir, { recursive: true });
    expect(fsState.rename).toHaveBeenCalledWith(expect.any(String), expectedPath);

    fsState.readFile.mockResolvedValue(
      JSON.stringify({ value: { name: "Actor" }, expiresAt: Date.now() + 1000 }),
    );
    await expect(cache.get("Actor")).resolves.toEqual({ name: "Actor" });
    expect(fsState.readFile).toHaveBeenCalledWith(expectedPath, "utf-8");
  });

  describe("observability", () => {
    it("emits cache.hit on a successful read", async () => {
      const cache = new DiskCache<{ name: string }>();
      const entry = { value: { name: "DataStoreService" }, expiresAt: Date.now() + 1000 };
      fsState.readFile.mockResolvedValue(JSON.stringify(entry));

      await cache.get("DataStoreService");

      expect(captured).toHaveLength(1);
      expect(captured[0]).toMatchObject({
        event: "cache.hit",
        source: "disk",
        hit: true,
        key: "DataStoreService",
      });
      expect(typeof captured[0]?.durationMs).toBe("number");
    });

    it("emits cache.miss when read fails", async () => {
      const cache = new DiskCache<{ name: string }>();
      fsState.readFile.mockRejectedValue(new Error("missing"));

      await cache.get("DataStoreService");

      expect(captured).toHaveLength(1);
      expect(captured[0]).toMatchObject({
        event: "cache.miss",
        source: "disk",
        key: "DataStoreService",
      });
      expect(typeof captured[0]?.durationMs).toBe("number");
    });

    it("emits cache.miss for expired entries", async () => {
      const cache = new DiskCache<{ name: string }>();
      const entry = { value: { name: "DataStoreService" }, expiresAt: Date.now() - 1 };
      fsState.readFile.mockResolvedValue(JSON.stringify(entry));

      await cache.get("DataStoreService");

      expect(captured[0]).toMatchObject({ event: "cache.miss", source: "disk" });
    });

    it("emits cache.write after a successful set", async () => {
      const cache = new DiskCache<{ name: string }>();
      fsState.mkdir.mockResolvedValue(undefined);
      fsState.writeFile.mockResolvedValue(undefined);

      await cache.set("DataStoreService", { name: "DataStoreService" });

      expect(captured).toHaveLength(1);
      expect(captured[0]).toMatchObject({
        event: "cache.write",
        source: "disk",
        key: "DataStoreService",
      });
    });

    it("does not emit cache.write when the write fails", async () => {
      const cache = new DiskCache<{ name: string }>();
      fsState.mkdir.mockResolvedValue(undefined);
      fsState.writeFile.mockRejectedValue(new Error("disk full"));

      await cache.set("DataStoreService", { name: "DataStoreService" });

      expect(captured.some((e) => e.event === "cache.write")).toBe(false);
    });
  });
});
