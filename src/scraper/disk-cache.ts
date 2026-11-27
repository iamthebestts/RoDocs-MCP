import { createHash } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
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

function makeCacheKey(topic: string): string {
  const hash = getEngineVersionHash();
  return createHash("sha256").update(`${topic}:${hash}`).digest("hex");
}

export class DiskCache<T> {
  async get(topic: string): Promise<T | undefined> {
    const elapsed = startTimer();
    const key = makeCacheKey(topic);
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
    const key = makeCacheKey(topic);
    const cacheDir = resolveCacheDir();
    const filePath = join(cacheDir, `${key}.json`);
    const entry: DiskEntry<T> = { value, expiresAt: Date.now() + TTL_MS };
    try {
      await mkdir(cacheDir, { recursive: true });
      await writeFile(filePath, JSON.stringify(entry), "utf-8");
      observe({ event: "cache.write", source: "disk", key: topic });
    } catch {
      // silently continue — memory cache still works
    }
  }
}
