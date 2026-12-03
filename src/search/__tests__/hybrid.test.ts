import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SqliteStore } from "../../store/sqlite-store.js";
import { reciprocalRankFusion } from "../hybrid.js";

describe("reciprocalRankFusion()", () => {
  it("combines ranks from both lists", () => {
    const bm25 = [
      { id: "a", bm25Rank: 1 },
      { id: "b", bm25Rank: 2 },
    ];
    const vec = [
      { id: "b", vecRank: 1 },
      { id: "a", vecRank: 2 },
    ];
    const result = reciprocalRankFusion(bm25, vec, 60, 10);
    expect(result.map((r) => r.id)).toContain("a");
    expect(result.map((r) => r.id)).toContain("b");
  });

  it("applies soft penalty for docs absent from one list", () => {
    const limit = 5;
    const bm25 = [{ id: "only-bm25", bm25Rank: 1 }];
    const vec = [{ id: "only-vec", vecRank: 1 }];
    const result = reciprocalRankFusion(bm25, vec, 60, limit);
    expect(result).toHaveLength(2);
    const [scoreA, scoreB] = result.map((r) => r.rrfScore);
    expect(scoreA).toBeCloseTo(scoreB ?? 0, 6);
  });

  it("returns results sorted by rrfScore descending", () => {
    const bm25 = [
      { id: "best", bm25Rank: 1 },
      { id: "mid", bm25Rank: 2 },
      { id: "worst", bm25Rank: 3 },
    ];
    const vec = [
      { id: "best", vecRank: 1 },
      { id: "mid", vecRank: 2 },
      { id: "worst", vecRank: 3 },
    ];
    const result = reciprocalRankFusion(bm25, vec, 60, 10);
    expect(result[0]?.id).toBe("best");
    expect(result[1]?.id).toBe("mid");
    expect(result[2]?.id).toBe("worst");
  });

  it("respects limit", () => {
    const bm25 = Array.from({ length: 20 }, (_, i) => ({ id: `doc${i}`, bm25Rank: i + 1 }));
    const result = reciprocalRankFusion(bm25, [], 60, 5);
    expect(result).toHaveLength(5);
  });

  it("handles empty bm25 list", () => {
    const vec = [{ id: "x", vecRank: 1 }];
    const result = reciprocalRankFusion([], vec, 60, 10);
    expect(result).toHaveLength(1);
    expect(result[0]?.id).toBe("x");
  });

  it("handles both lists empty", () => {
    const result = reciprocalRankFusion([], [], 60, 10);
    expect(result).toHaveLength(0);
  });
});

vi.mock("../../embedding/embedder.js", () => ({
  embed: vi.fn(),
}));

vi.mock("../index.js", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../index.js")>();
  return {
    ...mod,
    searchApis: vi
      .fn()
      .mockResolvedValue([{ type: "class", name: "TweenService", path: "TweenService", score: 1 }]),
    searchGuides: vi.fn().mockResolvedValue([]),
  };
});

vi.mock("../../devforum/search.js", () => ({
  searchDevForumStore: vi.fn().mockResolvedValue({ results: [] }),
}));

import { embed } from "../../embedding/embedder.js";
import type { IKeyValueStore } from "../../store/store-interface.js";
import { hybridSearch } from "../hybrid.js";

const mockEmbed = vi.mocked(embed);

function makeStoreMock() {
  return {
    getPath: () => "/tmp/store.db",
    get: vi.fn(),
    put: vi.fn(),
    del: vi.fn(),
    keys: vi.fn().mockResolvedValue([]),
    clear: vi.fn(),
    open: vi.fn(),
    close: vi.fn(),
    isOpen: () => true,
  } as unknown as IKeyValueStore;
}

function makeDbMock(vecRows: Array<{ id: string; distance: number }>) {
  const stmt = { all: vi.fn().mockReturnValue(vecRows) };
  return { prepare: vi.fn().mockReturnValue(stmt) };
}

function makeStoreWithDb(
  dbMock: ReturnType<typeof makeDbMock>,
): IKeyValueStore & { getDb(): unknown } {
  return { ...makeStoreMock(), getDb: () => dbMock } as unknown as IKeyValueStore & {
    getDb(): unknown;
  };
}

describe("hybridSearch()", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns searchMode: bm25 when embed throws (fallback)", async () => {
    mockEmbed.mockRejectedValue(new Error("model not loaded"));

    const store = makeStoreMock();
    const result = await hybridSearch(store, "tweenservice", "docs", 5);

    expect(result.searchMode).toBe("bm25");
    expect(Array.isArray(result.results)).toBe(true);
  });

  it("returns searchMode: bm25 when embed succeeds but store has no getDb", async () => {
    mockEmbed.mockResolvedValue([new Float32Array(384).fill(0.1)]);

    const store = makeStoreMock();
    const result = await hybridSearch(store, "tweenservice", "docs", 5);

    expect(result.searchMode).toBe("bm25");
  });

  it("returns searchMode: hybrid when embed succeeds and store has getDb", async () => {
    const vec = new Float32Array(384).fill(0.1);
    mockEmbed.mockResolvedValue([vec]);

    const db = makeDbMock([
      { id: "doc-alpha", distance: 0.1 },
      { id: "doc-beta", distance: 0.2 },
    ]);
    const store = makeStoreWithDb(db);

    const result = await hybridSearch(store, "tweenservice", "docs", 5);

    expect(result.searchMode).toBe("hybrid");
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("vec_items"));
  });

  it("fuses BM25 and vector candidates via RRF when hybrid path succeeds", async () => {
    const vec = new Float32Array(384).fill(0.05);
    mockEmbed.mockResolvedValue([vec]);

    // vec returns same id as what BM25 would rank — bm25Ranked may be empty
    // (searchApis falls back to []) so fusedResults will be empty array,
    // but searchMode must still be "hybrid"
    const db = makeDbMock([{ id: "tweenservice", distance: 0.05 }]);
    const store = makeStoreWithDb(db);

    const result = await hybridSearch(store, "tweenservice", "docs", 5);

    expect(result.searchMode).toBe("hybrid");
    expect(Array.isArray(result.results)).toBe(true);
  });

  it("hydrates and returns vector-only hits that BM25 did not return", async () => {
    const vec = new Float32Array(384).fill(0.1);
    mockEmbed.mockResolvedValue([vec]);

    const db = makeDbMock([{ id: "RunService", distance: 0.02 }]);
    const store = makeStoreWithDb(db);

    const result = await hybridSearch(store, "frame loop", "docs", 5);

    expect(result.searchMode).toBe("hybrid");
    expect(mockEmbed).toHaveBeenCalledWith(["frame loop"], { mode: "query" });
    expect(result.results.map((r) => r.name)).toContain("RunService");
  });

  it("uses exact source = ? for filtered searches and omits source filter for all", async () => {
    const vec = new Float32Array(384).fill(0.1);
    mockEmbed.mockResolvedValue([vec]);

    const docsDb = makeDbMock([{ id: "RunService", distance: 0.02 }]);
    await hybridSearch(makeStoreWithDb(docsDb), "frame loop", "docs", 5);
    const docsSql = docsDb.prepare.mock.calls.map((c) => String(c[0]));
    expect(docsSql.some((s) => s.includes("source = ?") && !s.includes("LIKE"))).toBe(true);

    const allDb = makeDbMock([{ id: "RunService", distance: 0.02 }]);
    await hybridSearch(makeStoreWithDb(allDb), "frame loop", "all", 5);
    const allSql = allDb.prepare.mock.calls.map((c) => String(c[0]));
    expect(allSql.some((s) => s.includes("WHERE embedding MATCH ? LIMIT ?"))).toBe(true);
    expect(allSql.some((s) => s.includes("LIKE"))).toBe(false);
  });

  it("executes real sqlite-vec KNN queries for both filtered and all sources", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rodocs-hybrid-vec-"));
    const store = new SqliteStore({ cacheDir: dir });
    await store.open();

    try {
      // Empty vec_items short-circuits before loading ONNX model
      const emptyRes = await hybridSearch(store, "frame loop", "docs", 5);
      expect(emptyRes.searchMode).toBe("bm25");
      expect(mockEmbed).not.toHaveBeenCalled();

      const db = store.getDb();
      const targetVec = new Float32Array(384).fill(0);
      targetVec[0] = 1;
      const otherVec = new Float32Array(384).fill(0);
      otherVec[1] = 1;

      db.prepare("INSERT INTO vec_items (id, source, embedding) VALUES (?, ?, ?)").run(
        "RunService",
        "docs",
        targetVec,
      );
      db.prepare("INSERT INTO vec_items (id, source, embedding) VALUES (?, ?, ?)").run(
        "scripting/data/data-stores.md",
        "guides",
        otherVec,
      );

      mockEmbed.mockResolvedValue([targetVec]);

      const docsRes = await hybridSearch(store, "frame loop", "docs", 5);
      expect(docsRes.searchMode).toBe("hybrid");
      expect(docsRes.results.map((r) => r.name)).toContain("RunService");
      expect(docsRes.results.map((r) => r.name)).not.toContain("scripting/data/data-stores.md");

      const allRes = await hybridSearch(store, "frame loop", "all", 5);
      expect(allRes.searchMode).toBe("hybrid");
      expect(allRes.results.map((r) => r.name)).toContain("RunService");
      expect(allRes.results.map((r) => r.name)).toContain("scripting/data/data-stores.md");
    } finally {
      await store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
