import axios from "axios";
import { observe, startTimer } from "../utils/logger.js";
import { APP_VERSION } from "../utils/version.js";
import { MemoryCache } from "./cache.js";
import { DiskCache } from "./disk-cache.js";
import type { ApiKind, CodeSample, RobloxDocEntry } from "./fetch.js";

export interface HydratedSamplePayload {
  identifier: string;
  displayName?: string | undefined;
  description?: string | undefined;
  location?: string | undefined;
  language: CodeSample["language"];
  code: string;
}

export type SampleMap = Record<string, HydratedSamplePayload>;

const CREATOR_HUB_REFERENCE_BASE = "https://create.roblox.com/docs/reference/engine";
const REQUEST_TIMEOUT_MS = 7_000;
const MAX_CONCURRENT_FETCHES = 3;
const MAX_WALK_DEPTH = 32;

const NEGATIVE_NOT_FOUND_TTL_MS = 30 * 60 * 1000;
const NEGATIVE_TRANSIENT_TTL_MS = 2 * 60 * 1000;
const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_OPEN_DEFAULT_MS = 60 * 1000;
const CIRCUIT_MIN_COOLDOWN_MS = 5 * 1000;
const CIRCUIT_MAX_COOLDOWN_MS = 5 * 60 * 1000;

const KIND_TO_CATEGORY: Record<ApiKind, string> = {
  class: "classes",
  datatype: "datatypes",
  enum: "enums",
  global: "globals",
  library: "libraries",
};

const NEXT_DATA_SCRIPT_RE = /<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i;
const MARKDOWN_CODE_FENCE_RE = /```([a-zA-Z0-9_-]*)[ \t]*\r?\n([\s\S]*?)```/g;

const http = axios.create({
  timeout: REQUEST_TIMEOUT_MS,
  headers: {
    "User-Agent": `rodocsmcp/${APP_VERSION}`,
    Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
  },
});

class Semaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  private readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.active < this.limit) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.waiters.push(() => {
        this.active += 1;
        resolve();
      });
    });
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiters.shift();
    if (next !== undefined) {
      next();
    }
  }
}

const memSampleCache = new MemoryCache<SampleMap>(10 * 60 * 1000, "code-samples-memory");
const diskSampleCache = new DiskCache<SampleMap>("code-samples");
const inFlightFetches = new Map<string, Promise<SampleMap | null>>();
const negativeCache = new Map<string, number>();
const fetchSemaphore = new Semaphore(MAX_CONCURRENT_FETCHES);

let consecutiveFailures = 0;
let circuitOpenUntil = 0;

export function resolveCategorySegment(kind: ApiKind | undefined): string | null {
  if (kind === undefined) return null;
  return KIND_TO_CATEGORY[kind] ?? null;
}

function normalizeLanguage(raw: string | undefined): CodeSample["language"] {
  const normalized = (raw ?? "").trim().toLowerCase();
  if (normalized === "" || normalized === "lua" || normalized === "luau") {
    return "luau";
  }
  if (normalized === "ts" || normalized === "typescript") {
    return "typescript";
  }
  if (normalized === "py" || normalized === "python") {
    return "python";
  }
  return "other";
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function walkForSamples(node: unknown, seen: WeakSet<object>, out: SampleMap, depth: number): void {
  if (depth > MAX_WALK_DEPTH || typeof node !== "object" || node === null) {
    return;
  }
  if (seen.has(node)) {
    return;
  }
  seen.add(node);

  if (Array.isArray(node)) {
    for (const item of node) {
      walkForSamples(item, seen, out, depth + 1);
    }
    return;
  }

  if (!isPlainRecord(node)) {
    return;
  }

  const identifier = node.identifier;
  const codeSample = node.codeSample;
  if (
    typeof identifier === "string" &&
    identifier.trim() !== "" &&
    typeof codeSample === "string" &&
    codeSample.trim() !== ""
  ) {
    const id = identifier.trim();
    const displayName =
      typeof node.displayName === "string" && node.displayName.trim() !== ""
        ? node.displayName.trim()
        : undefined;
    const description =
      typeof node.description === "string" && node.description.trim() !== ""
        ? node.description.trim()
        : undefined;
    const location =
      typeof node.location === "string" && node.location.trim() !== ""
        ? node.location.trim()
        : undefined;
    const language = normalizeLanguage(typeof node.language === "string" ? node.language : "luau");

    const existing = out[id];
    const candidate: HydratedSamplePayload = {
      identifier: id,
      code: codeSample,
      language,
      displayName: displayName ?? existing?.displayName,
      description: description ?? existing?.description,
      location: location ?? existing?.location,
    };
    out[id] = candidate;
  }

  for (const val of Object.values(node)) {
    if (typeof val === "object" && val !== null) {
      walkForSamples(val, seen, out, depth + 1);
    }
  }
}

/** Extracts hydrated code samples by identifier from Creator Hub HTML (`__NEXT_DATA__`). */
export function extractNextDataSamples(html: string): SampleMap {
  const match = html.match(NEXT_DATA_SCRIPT_RE);
  const rawJson = match?.[1];
  if (rawJson === undefined || rawJson.trim() === "") {
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {};
  }

  const out: SampleMap = {};
  walkForSamples(parsed, new WeakSet<object>(), out, 0);
  return out;
}

/** Pure fallback extractor for fenced code blocks embedded in YAML markdown descriptions. */
export function extractMarkdownCodeSamples(markdown: string, topicName: string): CodeSample[] {
  if (!markdown.includes("```")) {
    return [];
  }

  const samples: CodeSample[] = [];
  const seenCode = new Set<string>();
  let index = 0;

  for (const match of markdown.matchAll(MARKDOWN_CODE_FENCE_RE)) {
    const rawLang = match[1];
    const rawCode = match[2] ?? "";
    const trimmed = rawCode.trim();
    if (trimmed === "" || seenCode.has(trimmed)) {
      continue;
    }
    seenCode.add(trimmed);
    index += 1;
    samples.push({
      identifier: `${topicName}-inline-${index}`,
      displayName: `${topicName} Example ${index}`,
      description: "",
      language: normalizeLanguage(rawLang),
      code: rawCode.replace(/\r\n/g, "\n").replace(/\n$/, ""),
    });
  }

  return samples;
}

function isNegativelyCached(cacheKey: string): boolean {
  const expiresAt = negativeCache.get(cacheKey);
  if (expiresAt === undefined) return false;
  if (Date.now() > expiresAt) {
    negativeCache.delete(cacheKey);
    return false;
  }
  return true;
}

function parseRetryAfterMs(headerValue: unknown): number | null {
  if (typeof headerValue !== "string" && typeof headerValue !== "number") {
    return null;
  }
  const str = String(headerValue).trim();
  const seconds = Number(str);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(
      CIRCUIT_MAX_COOLDOWN_MS,
      Math.max(CIRCUIT_MIN_COOLDOWN_MS, Math.round(seconds * 1000)),
    );
  }
  const dateMs = Date.parse(str);
  if (!Number.isNaN(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) {
      return Math.min(CIRCUIT_MAX_COOLDOWN_MS, Math.max(CIRCUIT_MIN_COOLDOWN_MS, delta));
    }
  }
  return null;
}

function recordNetworkFailure(err: unknown): { isNotFound: boolean } {
  if (axios.isAxiosError(err)) {
    const status = err.response?.status;
    if (status === 404) {
      return { isNotFound: true };
    }
    if (status === 429) {
      consecutiveFailures = Math.max(consecutiveFailures + 1, CIRCUIT_FAILURE_THRESHOLD);
      const retryMs = parseRetryAfterMs(err.response?.headers?.["retry-after"]);
      circuitOpenUntil = Date.now() + (retryMs ?? CIRCUIT_OPEN_DEFAULT_MS);
      return { isNotFound: false };
    }
  }

  consecutiveFailures += 1;
  if (consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
    circuitOpenUntil = Date.now() + CIRCUIT_OPEN_DEFAULT_MS;
  }
  return { isNotFound: false };
}

async function fetchSampleMapFromNetwork(
  category: string,
  topicName: string,
  cacheKey: string,
): Promise<SampleMap | null> {
  if (Date.now() < circuitOpenUntil) {
    observe({
      event: "code_samples.circuit_open",
      source: "code_samples",
      key: cacheKey,
    });
    return null;
  }

  return fetchSemaphore.run(async () => {
    if (Date.now() < circuitOpenUntil) {
      observe({
        event: "code_samples.circuit_open",
        source: "code_samples",
        key: cacheKey,
      });
      return null;
    }

    const elapsed = startTimer();
    const url = `${CREATOR_HUB_REFERENCE_BASE}/${category}/${encodeURIComponent(topicName)}`;

    try {
      const { data: html } = await http.get<string>(url, {
        responseType: "text",
      });

      consecutiveFailures = 0;
      circuitOpenUntil = 0;

      const sampleMap = typeof html === "string" ? extractNextDataSamples(html) : {};
      const count = Object.keys(sampleMap).length;

      if (count === 0) {
        negativeCache.set(cacheKey, Date.now() + NEGATIVE_NOT_FOUND_TTL_MS);
        observe({
          event: "code_samples.miss",
          source: "code_samples",
          key: cacheKey,
          durationMs: elapsed(),
        });
        return {};
      }

      memSampleCache.set(cacheKey, sampleMap);
      await diskSampleCache.set(cacheKey, sampleMap);
      observe({
        event: "code_samples.fetch",
        source: "code_samples",
        key: cacheKey,
        durationMs: elapsed(),
        metadata: { count },
      });
      return sampleMap;
    } catch (err: unknown) {
      const { isNotFound } = recordNetworkFailure(err);
      negativeCache.set(
        cacheKey,
        Date.now() + (isNotFound ? NEGATIVE_NOT_FOUND_TTL_MS : NEGATIVE_TRANSIENT_TTL_MS),
      );
      observe({
        event: "code_samples.error",
        source: "code_samples",
        key: cacheKey,
        durationMs: elapsed(),
        metadata: {
          notFound: isNotFound,
          message: err instanceof Error ? err.message : String(err),
        },
      });
      return null;
    }
  });
}

async function resolveSampleMap(category: string, topicName: string): Promise<SampleMap | null> {
  const cacheKey = `${category}:${topicName}`;

  const memHit = memSampleCache.get(cacheKey);
  if (memHit !== undefined) {
    observe({
      event: "code_samples.hit",
      source: "code_samples",
      hit: true,
      key: cacheKey,
      strategy: "memory",
    });
    return memHit;
  }

  if (isNegativelyCached(cacheKey)) {
    observe({
      event: "code_samples.negative_hit",
      source: "code_samples",
      key: cacheKey,
    });
    return null;
  }

  const existingFlight = inFlightFetches.get(cacheKey);
  if (existingFlight !== undefined) {
    return existingFlight;
  }

  const flightPromise = (async (): Promise<SampleMap | null> => {
    const diskHit = await diskSampleCache.get(cacheKey);
    if (diskHit !== undefined) {
      memSampleCache.set(cacheKey, diskHit);
      observe({
        event: "code_samples.hit",
        source: "code_samples",
        hit: true,
        key: cacheKey,
        strategy: "disk",
      });
      return diskHit;
    }

    return fetchSampleMapFromNetwork(category, topicName, cacheKey);
  })();

  inFlightFetches.set(cacheKey, flightPromise);
  try {
    return await flightPromise;
  } finally {
    inFlightFetches.delete(cacheKey);
  }
}

function mergeSample(base: CodeSample, hydrated: HydratedSamplePayload | undefined): CodeSample {
  if (base.code.trim() !== "") {
    return { ...base };
  }
  if (hydrated === undefined || hydrated.code.trim() === "") {
    return { ...base };
  }

  const merged: CodeSample = {
    identifier: base.identifier,
    displayName: hydrated.displayName ?? base.displayName,
    description: hydrated.description ?? base.description,
    language: hydrated.language || base.language,
    code: hydrated.code,
  };
  const location = hydrated.location ?? base.location;
  if (location !== undefined) {
    merged.location = location;
  }
  return merged;
}

/**
 * Immutably hydrates missing Luau `code` in `entry.class.codeSamples` from Creator Hub
 * (`__NEXT_DATA__`), with single-flight deduplication, L1/L2 caching, negative caching,
 * circuit breaker protection, and inline markdown fallback. Never throws.
 */
export async function hydrateCodeSamples(entry: RobloxDocEntry): Promise<RobloxDocEntry> {
  const existingSamples = entry.class.codeSamples;

  if (existingSamples.length === 0) {
    const inlineSamples = extractMarkdownCodeSamples(entry.class.description, entry.class.name);
    if (inlineSamples.length === 0) {
      return entry;
    }
    return {
      ...entry,
      class: {
        ...entry.class,
        codeSamples: inlineSamples,
      },
    };
  }

  const needsHydration = existingSamples.some((sample) => sample.code.trim() === "");
  if (!needsHydration) {
    return entry;
  }

  const category = resolveCategorySegment(entry.class.kind);
  const sampleMap = category !== null ? await resolveSampleMap(category, entry.class.name) : null;

  const mergedSamples = existingSamples.map((sample) =>
    mergeSample(sample, sampleMap?.[sample.identifier]),
  );

  const anyCodeHydrated = mergedSamples.some((sample) => sample.code.trim() !== "");
  const finalSamples = anyCodeHydrated
    ? mergedSamples
    : (() => {
        const inlineSamples = extractMarkdownCodeSamples(entry.class.description, entry.class.name);
        return inlineSamples.length > 0 ? [...mergedSamples, ...inlineSamples] : mergedSamples;
      })();

  return {
    ...entry,
    class: {
      ...entry.class,
      codeSamples: finalSamples,
    },
  };
}

export function _resetCodeSampleHydratorForTesting(): void {
  memSampleCache.clear();
  inFlightFetches.clear();
  negativeCache.clear();
  consecutiveFailures = 0;
  circuitOpenUntil = 0;
}

export const _codeSampleHttpClientForTesting = http;
