import { symlinkSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SqliteStore } from "../../store/sqlite-store.js";

const cliState = vi.hoisted(() => {
  const connect = vi.fn();

  class FakeTransport {}

  return {
    connect,
    FakeTransport,
    createServer: vi.fn(() => ({
      server: {
        connect,
      },
      scheduler: {},
      shutdown: vi.fn(),
    })),
    scrapeTopic: vi.fn(),
    scrapeIndex: vi.fn(),
    findClosestApiName: vi.fn(),
    fetchGuide: vi.fn(),
    fetchGuideIndex: vi.fn(),
    searchGuides: vi.fn(),
    runDaemonClient: vi.fn(),
    startDaemonServer: vi.fn(),
  };
});

vi.mock("@modelcontextprotocol/sdk/server/stdio.js", () => ({
  StdioServerTransport: cliState.FakeTransport,
}));

vi.mock("../../server/index.js", () => ({
  createServer: cliState.createServer,
}));

vi.mock("../../daemon/index.js", () => ({
  runDaemonClient: cliState.runDaemonClient,
  startDaemonServer: cliState.startDaemonServer,
}));

vi.mock("../../scraper/index.js", () => ({
  scrapeTopic: cliState.scrapeTopic,
  scrapeIndex: cliState.scrapeIndex,
  findClosestApiName: cliState.findClosestApiName,
}));

vi.mock("../../scraper/guides.js", () => ({
  fetchGuide: cliState.fetchGuide,
  fetchGuideIndex: cliState.fetchGuideIndex,
  searchGuides: cliState.searchGuides,
}));

function createEntry(name: string) {
  return {
    class: {
      name,
      summary: "Summary",
      description: "Description",
      inherits: [],
      descendants: [],
      tags: [],
      deprecationMessage: "",
      codeSamples: [],
      ownMembers: {
        properties: [],
        methods: [],
        events: [],
        callbacks: [],
      },
    },
    inheritedMembers: [],
  };
}

async function loadCli() {
  return import("../index.js");
}

describe("modern cli commands", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("starts stdio server through serve", async () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    cliState.connect.mockResolvedValue(undefined);

    const { main } = await loadCli();
    await main(["serve"]);

    expect(cliState.createServer).toHaveBeenCalledTimes(1);
    expect(cliState.connect).toHaveBeenCalledTimes(1);

    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  });

  it("routes api get/list/find commands", async () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    cliState.scrapeTopic.mockResolvedValue({
      ok: true,
      topic: "TweenService",
      entry: createEntry("TweenService"),
    });
    cliState.scrapeIndex.mockResolvedValue({
      ok: true,
      classes: ["Actor"],
      datatypes: [],
      enums: [],
      globals: [],
      libraries: [],
    });
    cliState.findClosestApiName.mockResolvedValue("TweenService");

    const { main } = await loadCli();
    await main(["api", "get", "TweenService"]);
    await main(["api", "list"]);
    await main(["api", "find", "tweenserv"]);

    expect(cliState.scrapeTopic).toHaveBeenCalledWith("TweenService", undefined);
    expect(cliState.scrapeIndex).toHaveBeenCalledWith(undefined);
    expect(cliState.findClosestApiName).toHaveBeenCalledWith("tweenserv", undefined);

    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  });

  it("routes guides search/get/list commands", async () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    cliState.searchGuides.mockResolvedValue([
      {
        path: "tutorials/save-player-data.md",
        title: "Save player data",
        description: "",
        category: "tutorials",
      },
    ]);
    cliState.fetchGuide.mockResolvedValue({
      path: "tutorials/save-player-data.md",
      markdown: "# Save player data",
    });
    cliState.fetchGuideIndex.mockResolvedValue([
      {
        path: "tutorials/save-player-data.md",
        title: "",
        description: "",
        category: "tutorials",
      },
    ]);

    const { main } = await loadCli();
    await main(["guides", "search", "data"]);
    await main(["guides", "get", "tutorials/save-player-data.md"]);
    await main(["guides", "list", "--json"]);

    expect(cliState.searchGuides).toHaveBeenCalledWith("data", undefined);
    expect(cliState.fetchGuide).toHaveBeenCalledWith("tutorials/save-player-data.md", undefined);
    expect(cliState.fetchGuideIndex).toHaveBeenCalledWith(undefined);

    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  });

  it("prints version for --version and version command", async () => {
    const writes: string[] = [];
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });

    const { main } = await loadCli();
    await main(["--version"]);
    await main(["version"]);

    expect(writes).toEqual(["2.0.0\n", "2.0.0\n"]);
    stdoutSpy.mockRestore();
  });

  it("clears fastflags per-file ETags and devforum discovery sync state on cache clear", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rodocs-cli-clear-"));
    const previous = process.env.RODOCS_CACHE_DIR;
    process.env.RODOCS_CACHE_DIR = dir;
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    try {
      const store = new SqliteStore({ cacheDir: dir });
      await store.open();
      await store.put("fastflags:FFlagTest", { name: "FFlagTest" });
      await store.put("sync:fastflags:PCClient.json", { etag: "abc" });
      await store.put("sync:seed:fastflags", { lastSyncAt: 1 });
      await store.put("devforum:10", { id: 10 });
      await store.put("sync:devforum", {
        metadata: { discoveryCache: { cachedAt: 1, candidates: [] } },
      });
      await store.put("sync:seed:devforum", { lastSyncAt: 1 });
      await store.close();

      const { main } = await loadCli();
      await main(["cache", "clear", "fastflags"]);

      const checkFf = new SqliteStore({ cacheDir: dir });
      await checkFf.open();
      expect(await checkFf.get("fastflags:FFlagTest")).toBeNull();
      expect(await checkFf.get("sync:fastflags:PCClient.json")).toBeNull();
      expect(await checkFf.get("sync:seed:fastflags")).toBeNull();
      expect(await checkFf.get("devforum:10")).toEqual({ id: 10 });
      await checkFf.close();

      await main(["cache", "clear", "devforum"]);

      const checkDf = new SqliteStore({ cacheDir: dir });
      await checkDf.open();
      expect(await checkDf.get("devforum:10")).toBeNull();
      expect(await checkDf.get("sync:devforum")).toBeNull();
      expect(await checkDf.get("sync:seed:devforum")).toBeNull();
      await checkDf.close();
    } finally {
      stdoutSpy.mockRestore();
      if (previous === undefined) delete process.env.RODOCS_CACHE_DIR;
      else process.env.RODOCS_CACHE_DIR = previous;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("isSameEntryFile matches identical paths and symlinks", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rodocs-cli-entry-"));
    try {
      const realFile = join(dir, "cli.js");
      const otherFile = join(dir, "other.js");
      await writeFile(realFile, "");
      await writeFile(otherFile, "");

      const { isSameEntryFile } = await loadCli();
      const moduleUrl = pathToFileURL(realFile).href;

      expect(isSameEntryFile(moduleUrl, realFile)).toBe(true);
      expect(isSameEntryFile(moduleUrl, resolve(dir, ".", "cli.js"))).toBe(true);
      expect(isSameEntryFile(moduleUrl, otherFile)).toBe(false);
      expect(isSameEntryFile(moduleUrl, undefined)).toBe(false);

      const linkPath = join(dir, "cli-link.js");
      try {
        symlinkSync(realFile, linkPath);
        expect(isSameEntryFile(moduleUrl, linkPath)).toBe(true);
      } catch (err) {
        // Windows without Developer Mode may disallow symlinks (EPERM)
        if ((err as NodeJS.ErrnoException).code !== "EPERM") throw err;
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
