import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { observe, startTimer } from "../utils/logger.js";
import { getEngineVersionHash } from "./fetch.js";

const TTL_MS = 24 * 60 * 60 * 1000;

function resolveCacheDir(): string {
  return process.env.RODOCS_CACHE_DIR ?? join(homedir(), ".cache", "rodocsmcp");
}

interface DiskEntry<T> {
  value: T;
  expiresAt: number;
}

function makeCacheKey(topic: string, namespace: string): string {
  const hash = getEngineVersionHash();
  const payload = namespace ? `${namespace}:${topic}:${hash}` : `${topic}:${hash}`;
  return createHash("sha256").update(payload).digest("hex");
}

export class DiskCache<T> {
  private readonly namespace: string;
  private readonly ttlMs: number;

  constructor(namespace = "", ttlMs: number = TTL_MS) {
    this.namespace = namespace;
    this.ttlMs = ttlMs;
  }

  async get(topic: string): Promise<T | undefined> {
    const elapsed = startTimer();
    const key = makeCacheKey(topic, this.namespace);
    const filePath = join(resolveCacheDir(), `${key}.json`);
    try {
      const raw = await readFile(filePath, "utf-8");
      const entry = JSON.parse(raw) as DiskEntry<T>;
      if (Date.now() > entry.expiresAt) {
        await unlink(filePath).catch(() => undefined);
        observe({ event: "cache.miss", source: "disk", key: topic, durationMs: elapsed() });
        return undefined;
      }
      observe({ event: "cache.hit", source: "disk", hit: true, key: topic, durationMs: elapsed() });
      return entry.value;
    } catch {
      observe({ event: "cache.miss", source: "disk", key: topic, durationMs: elapsed() });
      return undefined;
    }
  }

  async set(topic: string, value: T): Promise<void> {
    const key = makeCacheKey(topic, this.namespace);
    const cacheDir = resolveCacheDir();
    const filePath = join(cacheDir, `${key}.json`);
    const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    const entry: DiskEntry<T> = { value, expiresAt: Date.now() + this.ttlMs };
    try {
      await mkdir(cacheDir, { recursive: true });
      await writeFile(tmpPath, JSON.stringify(entry), "utf-8");
      await rename(tmpPath, filePath);
      observe({ event: "cache.write", source: "disk", key: topic });
    } catch {
      await unlink(tmpPath).catch(() => undefined);
      // silently continue — memory cache still works
    }
  }
}
