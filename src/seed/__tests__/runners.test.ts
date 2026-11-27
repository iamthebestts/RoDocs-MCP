import { beforeEach, describe, expect, it, vi } from "vitest";

const runnerMocks = vi.hoisted(() => ({
  ensureApiIndex: vi.fn(async () => {}),
  ensureGuideIndex: vi.fn(async () => {}),
  buildDocsEmbedDocs: vi.fn(async () => [{ id: "Actor", source: "docs" as const, text: "Actor" }]),
  buildGuidesEmbedDocs: vi.fn(async () => [
    { id: "scripting/intro.md", source: "guides" as const, text: "scripting intro" },
  ]),
}));

vi.mock("../../search/index.js", () => ({
  ensureApiIndex: runnerMocks.ensureApiIndex,
  ensureGuideIndex: runnerMocks.ensureGuideIndex,
}));

vi.mock("../../embedding/sources.js", () => ({
  buildDocsEmbedDocs: runnerMocks.buildDocsEmbedDocs,
  buildGuidesEmbedDocs: runnerMocks.buildGuidesEmbedDocs,
  buildFastflagsEmbedDocs: vi.fn(async () => []),
  buildDevforumEmbedDocs: vi.fn(async () => []),
}));

import type { IKeyValueStore } from "../../store/store-interface.js";
import {
  createEmbeddingIndexer,
  createSeedSourceRunners,
  runDocsSeed,
  runGuidesSeed,
  type SeedRunnersDeps,
} from "../runners.js";

function makeStore(withDb = false): IKeyValueStore {
  const base = {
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
  if (!withDb) return base;
  return {
    ...base,
    getDb: () => {
      throw new Error("db unavailable in test");
    },
  } as IKeyValueStore & { getDb(): unknown };
}

describe("seed runners", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("createEmbeddingIndexer() returns null when store has no getDb", () => {
    expect(createEmbeddingIndexer(makeStore(false))).toBeNull();
  });

  it("createSeedSourceRunners() returns one runner per source with honest one-shot batch sizes", () => {
    const runBatch = vi.fn();
    const deps: SeedRunnersDeps = {
      store: makeStore(),
      githubToken: undefined,
      embeddingIndexer: null,
      fastFlagScraper: { seed: vi.fn() } as unknown as SeedRunnersDeps["fastFlagScraper"],
      devForumPipeline: { seed: vi.fn() } as unknown as SeedRunnersDeps["devForumPipeline"],
    };

    const runners = createSeedSourceRunners(deps);
    expect(runners.map((r) => r.source)).toEqual(["docs", "guides", "fastflags", "devforum"]);
    for (const runner of runners) {
      expect(runner.batchSize).toBe(runner.estimatedTotal);
    }
    expect(runBatch).not.toHaveBeenCalled();
  });

  it("defers embeddings out of runBatch in createSeedSourceRunners()", async () => {
    const indexSource = vi.fn().mockResolvedValue(1);
    const seedFastflagsMock = vi.fn().mockResolvedValue({ added: 5, updated: 0 });
    const deps: SeedRunnersDeps = {
      store: makeStore(),
      githubToken: undefined,
      embeddingIndexer: { indexSource } as unknown as SeedRunnersDeps["embeddingIndexer"],
      fastFlagScraper: {
        seed: seedFastflagsMock,
      } as unknown as SeedRunnersDeps["fastFlagScraper"],
      devForumPipeline: { seed: vi.fn() } as unknown as SeedRunnersDeps["devForumPipeline"],
    };

    const runners = createSeedSourceRunners(deps);
    const ffRunner = runners.find((r) => r.source === "fastflags");
    expect(ffRunner).toBeDefined();

    await ffRunner?.runBatch({ source: "fastflags", batchSize: 12 });

    expect(seedFastflagsMock).toHaveBeenCalledTimes(1);
    expect(indexSource).not.toHaveBeenCalled();
  });

  it("skips building embed docs and calling indexSource when buildEmbeddings is false", async () => {
    const indexSource = vi.fn().mockResolvedValue(1);
    const updateSourceState = vi.fn(async () => {});
    const syncManager = {
      getSourceState: vi.fn(async () => null),
      updateSourceState,
    };
    const deps = {
      store: makeStore(),
      syncManager,
      githubToken: "tok",
      embeddingIndexer: { indexSource } as unknown as SeedRunnersDeps["embeddingIndexer"],
    };

    await runDocsSeed(deps, undefined, { buildEmbeddings: false });
    await runGuidesSeed(deps, undefined, { buildEmbeddings: false });

    expect(runnerMocks.ensureApiIndex).toHaveBeenCalledWith("tok");
    expect(runnerMocks.ensureGuideIndex).toHaveBeenCalledWith("tok");
    expect(runnerMocks.buildDocsEmbedDocs).not.toHaveBeenCalled();
    expect(runnerMocks.buildGuidesEmbedDocs).not.toHaveBeenCalled();
    expect(indexSource).not.toHaveBeenCalled();
    expect(updateSourceState).toHaveBeenCalledWith("seed:docs", expect.anything());
    expect(updateSourceState).toHaveBeenCalledWith("seed:guides", expect.anything());
  });
});
