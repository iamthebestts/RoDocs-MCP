import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI
const ANSI_RE = /\x1b\[[0-9;]*m/g;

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
  searchGuides: cliState.searchGuides,
}));

function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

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

describe("cli", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("prints help output", async () => {
    const stdoutChunks: string[] = [];
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdoutChunks.push(String(chunk));
      return true;
    });

    try {
      const { main } = await loadCli();
      await main(["--help"]);
      const out = stripAnsi(stdoutChunks.join(""));
      expect(out).toMatch(/USAGE/);
      expect(out).toMatch(/api find/);
      expect(out).toMatch(/--github-token <token>/);
    } finally {
      stdoutSpy.mockRestore();
    }
  }, 30_000);

  it("rejects a missing guide path", async () => {
    const stderrChunks: string[] = [];
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderrChunks.push(String(chunk));
      return true;
    });
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`EXIT:${code}`);
    }) as never);

    try {
      const { main } = await loadCli();
      await expect(main(["--guide", ""])).rejects.toThrow("EXIT:1");
      expect(stripAnsi(stderrChunks.join(""))).toMatch(/--guide requires a path argument/);
    } finally {
      stderrSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });

  it("rejects a missing search query", async () => {
    const stderrChunks: string[] = [];
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderrChunks.push(String(chunk));
      return true;
    });
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`EXIT:${code}`);
    }) as never);

    try {
      const { main } = await loadCli();
      await expect(main(["--find", ""])).rejects.toThrow("EXIT:1");
      expect(stripAnsi(stderrChunks.join(""))).toMatch(/--find requires a query argument/);
    } finally {
      stderrSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });

  it("passes an explicit github token to the stdio server", async () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    cliState.connect.mockResolvedValue(undefined);

    const { main } = await loadCli();
    await main(["--stdio", "--github-token", "pat-123"]);

    expect(cliState.createServer).toHaveBeenCalledWith({
      githubToken: "pat-123",
    });
    expect(cliState.connect).toHaveBeenCalledTimes(1);

    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  });

  it("keeps default invocation on the stdio path", async () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    cliState.connect.mockResolvedValue(undefined);

    const { main } = await loadCli();
    await main([]);

    expect(cliState.createServer).toHaveBeenCalledTimes(1);
    expect(cliState.connect).toHaveBeenCalledTimes(1);
    expect(cliState.runDaemonClient).not.toHaveBeenCalled();
    expect(cliState.startDaemonServer).not.toHaveBeenCalled();

    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  });

  it("starts daemon mode without writing to stdout", async () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    cliState.startDaemonServer.mockResolvedValue({
      close: vi.fn(async () => {}),
      activeConnections: vi.fn(() => 0),
      state: vi.fn(() => "ready"),
    });

    const { main } = await loadCli();
    await main(["--daemon"]);

    expect(cliState.startDaemonServer).toHaveBeenCalledOnce();
    expect(stdoutSpy).not.toHaveBeenCalled();

    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  });

  it("starts client mode without writing to stdout", async () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    cliState.runDaemonClient.mockResolvedValue(undefined);

    const { main } = await loadCli();
    await main(["--client", "--github-token", "pat-123"]);

    expect(cliState.runDaemonClient).toHaveBeenCalledWith(
      expect.objectContaining({ githubToken: "pat-123" }),
    );
    expect(stdoutSpy).not.toHaveBeenCalled();

    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  });

  it("falls back to GITHUB_TOKEN for topic lookups", async () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    cliState.scrapeTopic.mockResolvedValue({
      ok: true,
      topic: "Actor",
      entry: createEntry("Actor"),
    });

    const { main } = await loadCli();
    await main(["Actor"], { GITHUB_TOKEN: "env-token" });

    expect(cliState.scrapeTopic).toHaveBeenCalledWith("Actor", "env-token");

    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  });
});
