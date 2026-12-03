import { AxiosError, AxiosHeaders } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const diskState = vi.hoisted(() => {
  const store = new Map<string, unknown>();
  return {
    store,
    get: vi.fn(async (key: string) => store.get(key)),
    set: vi.fn(async (key: string, val: unknown) => {
      store.set(key, val);
    }),
  };
});

vi.mock("../disk-cache.js", () => {
  class FakeDiskCache {
    get = diskState.get;
    set = diskState.set;
  }
  return { DiskCache: FakeDiskCache };
});

import { _setLogEventSinkForTesting, type LogEvent } from "../../utils/logger.js";
import {
  _codeSampleHttpClientForTesting,
  _resetCodeSampleHydratorForTesting,
  extractMarkdownCodeSamples,
  extractNextDataSamples,
  hydrateCodeSamples,
  resolveCategorySegment,
} from "../code-samples.js";
import type { ApiKind, RobloxDocEntry } from "../fetch.js";

function makeEntry(
  name: string,
  options: {
    kind?: ApiKind | undefined;
    identifiers?: string[];
    preHydratedCode?: string;
    description?: string;
  } = {},
): RobloxDocEntry {
  const hasKindKey = "kind" in options;
  const kind = hasKindKey ? options.kind : "class";
  const identifiers = options.identifiers ?? ["Tween-Creation"];
  return {
    class: {
      ...(kind !== undefined ? { kind } : {}),
      name,
      summary: `${name} summary`,
      description: options.description ?? `${name} description`,
      inherits: [],
      descendants: [],
      tags: [],
      deprecationMessage: "",
      codeSamples: identifiers.map((id) => ({
        identifier: id,
        displayName: id.replace(/-/g, " "),
        description: "YAML fallback summary",
        language: "luau" as const,
        code: options.preHydratedCode ?? "",
      })),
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

function makeNextDataHtml(payload: unknown): string {
  return `<!DOCTYPE html><html><head></head><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(
    payload,
  )}</script></body></html>`;
}

function makeAxiosStatusError(status: number, headers?: Record<string, string>): AxiosError {
  const axiosHeaders = new AxiosHeaders(headers);
  return new AxiosError(
    `Request failed with status code ${status}`,
    String(status),
    undefined,
    undefined,
    {
      data: "",
      status,
      statusText: String(status),
      headers: axiosHeaders,
      config: { headers: axiosHeaders },
    },
  );
}

describe("code-samples hydrator", () => {
  let events: LogEvent[];
  let getSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-03T18:00:00.000Z"));
    diskState.store.clear();
    _resetCodeSampleHydratorForTesting();
    events = [];
    _setLogEventSinkForTesting((e) => events.push(e));
    getSpy = vi.spyOn(_codeSampleHttpClientForTesting, "get");
  });

  afterEach(() => {
    getSpy.mockRestore();
    _setLogEventSinkForTesting(null);
    _resetCodeSampleHydratorForTesting();
    vi.useRealTimers();
  });

  describe("resolveCategorySegment", () => {
    it("maps all supported API kinds and rejects undefined", () => {
      expect(resolveCategorySegment("class")).toBe("classes");
      expect(resolveCategorySegment("datatype")).toBe("datatypes");
      expect(resolveCategorySegment("enum")).toBe("enums");
      expect(resolveCategorySegment("global")).toBe("globals");
      expect(resolveCategorySegment("library")).toBe("libraries");
      expect(resolveCategorySegment(undefined)).toBeNull();
    });
  });

  describe("extractNextDataSamples", () => {
    it("extracts samples nested at arbitrary depths in __NEXT_DATA__", () => {
      const html = makeNextDataHtml({
        props: {
          pageProps: {
            nestedLayout: {
              classSamples: [
                {
                  identifier: "Tween-Creation",
                  displayName: "Tween Creation",
                  description: "Creates a tween.",
                  location: "ServerScriptService",
                  codeSample: 'local TweenService = game:GetService("TweenService")',
                },
              ],
              methods: [
                {
                  name: "Create",
                  codeSamples: [
                    {
                      identifier: "Looped-Tween",
                      codeSample: "tween:Play()",
                    },
                  ],
                },
              ],
            },
          },
        },
      });

      const samples = extractNextDataSamples(html);
      expect(Object.keys(samples)).toEqual(["Tween-Creation", "Looped-Tween"]);
      expect(samples["Tween-Creation"]).toEqual({
        identifier: "Tween-Creation",
        displayName: "Tween Creation",
        description: "Creates a tween.",
        location: "ServerScriptService",
        language: "luau",
        code: 'local TweenService = game:GetService("TweenService")',
      });
      expect(samples["Looped-Tween"]?.code).toBe("tween:Play()");
    });

    it("returns empty map on missing script or malformed JSON", () => {
      expect(extractNextDataSamples("<html><body>No script</body></html>")).toEqual({});
      expect(
        extractNextDataSamples(
          '<script id="__NEXT_DATA__" type="application/json">{broken</script>',
        ),
      ).toEqual({});
    });
  });

  describe("extractMarkdownCodeSamples", () => {
    it("extracts and deduplicates fenced Luau blocks", () => {
      const md = [
        "Intro paragraph",
        "```luau",
        "local x = 1",
        "```",
        "Duplicate:",
        "```lua",
        "local x = 1",
        "```",
        "TypeScript:",
        "```ts",
        "const y: number = 2;",
        "```",
      ].join("\n");

      const extracted = extractMarkdownCodeSamples(md, "TaskLib");
      expect(extracted).toHaveLength(2);
      expect(extracted[0]).toMatchObject({
        identifier: "TaskLib-inline-1",
        language: "luau",
        code: "local x = 1",
      });
      expect(extracted[1]).toMatchObject({
        identifier: "TaskLib-inline-2",
        language: "typescript",
        code: "const y: number = 2;",
      });
    });
  });

  describe("hydrateCodeSamples", () => {
    it("hydrates immutably without mutating the input entry", async () => {
      const original = makeEntry("TweenService", {
        identifiers: ["Tween-Creation", "Missing-Id"],
      });

      getSpy.mockResolvedValueOnce({
        data: makeNextDataHtml({
          samples: [
            {
              identifier: "Tween-Creation",
              displayName: "Official Tween Creation",
              description: "Official sample description",
              location: "ServerScriptService",
              codeSample: "local ts = game:GetService('TweenService')\nprint(ts)",
            },
          ],
        }),
      });

      const hydrated = await hydrateCodeSamples(original);

      // Input immutability check
      expect(original.class.codeSamples[0]?.code).toBe("");
      expect(hydrated).not.toBe(original);
      expect(hydrated.class).not.toBe(original.class);
      expect(hydrated.class.codeSamples).not.toBe(original.class.codeSamples);

      // Hydrated output check
      expect(hydrated.class.codeSamples[0]).toEqual({
        identifier: "Tween-Creation",
        displayName: "Official Tween Creation",
        description: "Official sample description",
        language: "luau",
        location: "ServerScriptService",
        code: "local ts = game:GetService('TweenService')\nprint(ts)",
      });
      // Unmatched identifier preserves YAML metadata cleanly
      expect(hydrated.class.codeSamples[1]?.code).toBe("");
      expect(hydrated.class.codeSamples[1]?.description).toBe("YAML fallback summary");
    });

    it("deduplicates concurrent requests via single-flight", async () => {
      let resolveHttp: ((val: { data: string }) => void) | undefined;
      getSpy.mockImplementationOnce(
        () =>
          new Promise<{ data: string }>((resolve) => {
            resolveHttp = resolve;
          }),
      );

      const entry = makeEntry("TweenService");
      const pending = Array.from({ length: 5 }, () => hydrateCodeSamples(entry));

      // Flush microtasks so diskCache.get resolves and network call starts
      await Promise.resolve();
      await Promise.resolve();

      expect(getSpy).toHaveBeenCalledTimes(1);

      resolveHttp?.({
        data: makeNextDataHtml({
          samples: [{ identifier: "Tween-Creation", codeSample: "print('tween')" }],
        }),
      });

      const results = await Promise.all(pending);
      expect(getSpy).toHaveBeenCalledTimes(1);
      for (const res of results) {
        expect(res.class.codeSamples[0]?.code).toBe("print('tween')");
      }
    });

    it("caps concurrent Creator Hub fetches at 3 via semaphore", async () => {
      let inFlight = 0;
      let maxObserved = 0;
      const resolvers: Array<() => void> = [];

      getSpy.mockImplementation(
        () =>
          new Promise<{ data: string }>((resolve) => {
            inFlight += 1;
            maxObserved = Math.max(maxObserved, inFlight);
            resolvers.push(() => {
              inFlight -= 1;
              resolve({
                data: makeNextDataHtml({
                  samples: [{ identifier: "Tween-Creation", codeSample: "print(1)" }],
                }),
              });
            });
          }),
      );

      const topics = ["ClassA", "ClassB", "ClassC", "ClassD", "ClassE", "ClassF"];
      const batchPromise = Promise.all(topics.map((t) => hydrateCodeSamples(makeEntry(t))));

      await Promise.resolve();
      await Promise.resolve();
      expect(maxObserved).toBe(3);
      expect(inFlight).toBe(3);

      while (resolvers.length > 0) {
        const next = resolvers.shift();
        next?.();
        await Promise.resolve();
        await Promise.resolve();
      }

      const settled = await batchPromise;
      expect(settled).toHaveLength(6);
      expect(maxObserved).toBe(3);
    });

    it("serves from L1 memory cache and L2 disk cache without hitting network", async () => {
      getSpy.mockResolvedValueOnce({
        data: makeNextDataHtml({
          samples: [{ identifier: "Tween-Creation", codeSample: "print('cached')" }],
        }),
      });

      const entry = makeEntry("TweenService");
      await hydrateCodeSamples(entry);
      expect(getSpy).toHaveBeenCalledTimes(1);
      expect(diskState.set).toHaveBeenCalledTimes(1);

      // Second call: L1 hit
      const fromMem = await hydrateCodeSamples(entry);
      expect(fromMem.class.codeSamples[0]?.code).toBe("print('cached')");
      expect(getSpy).toHaveBeenCalledTimes(1);

      // Reset L1 only (diskState.store retains L2 entry)
      _resetCodeSampleHydratorForTesting();
      const fromDisk = await hydrateCodeSamples(entry);
      expect(fromDisk.class.codeSamples[0]?.code).toBe("print('cached')");
      expect(getSpy).toHaveBeenCalledTimes(1);
    });

    it("applies negative cache on 404 without opening circuit breaker", async () => {
      getSpy.mockRejectedValueOnce(makeAxiosStatusError(404));

      const entry = makeEntry("ObscureClass");
      const first = await hydrateCodeSamples(entry);
      expect(first.class.codeSamples[0]?.code).toBe("");
      expect(getSpy).toHaveBeenCalledTimes(1);

      // Immediate retry hits negative cache — no extra HTTP request
      await hydrateCodeSamples(entry);
      expect(getSpy).toHaveBeenCalledTimes(1);
      expect(events.some((e) => e.event === "code_samples.negative_hit")).toBe(true);
    });

    it("opens circuit breaker after 3 consecutive transient failures and recovers after cooldown", async () => {
      getSpy.mockRejectedValue(makeAxiosStatusError(503));

      await hydrateCodeSamples(makeEntry("Fail1"));
      await hydrateCodeSamples(makeEntry("Fail2"));
      await hydrateCodeSamples(makeEntry("Fail3"));
      expect(getSpy).toHaveBeenCalledTimes(3);

      // 4th distinct topic short-circuits immediately without hitting network
      const skipped = await hydrateCodeSamples(makeEntry("BlockedByCircuit"));
      expect(skipped.class.codeSamples[0]?.code).toBe("");
      expect(getSpy).toHaveBeenCalledTimes(3);
      expect(events.some((e) => e.event === "code_samples.circuit_open")).toBe(true);

      // Advance past 60s circuit cooldown
      vi.advanceTimersByTime(61_000);
      getSpy.mockResolvedValueOnce({
        data: makeNextDataHtml({
          samples: [{ identifier: "Tween-Creation", codeSample: "print('recovered')" }],
        }),
      });

      const recovered = await hydrateCodeSamples(makeEntry("BlockedByCircuit"));
      expect(recovered.class.codeSamples[0]?.code).toBe("print('recovered')");
      expect(getSpy).toHaveBeenCalledTimes(4);
    });

    it("opens circuit immediately on 429 and honors Retry-After header", async () => {
      getSpy.mockRejectedValueOnce(makeAxiosStatusError(429, { "retry-after": "15" }));

      await hydrateCodeSamples(makeEntry("RateLimitedTopic"));
      expect(getSpy).toHaveBeenCalledTimes(1);

      // At +10s circuit is still open
      vi.advanceTimersByTime(10_000);
      await hydrateCodeSamples(makeEntry("AnotherTopic"));
      expect(getSpy).toHaveBeenCalledTimes(1);

      // At +16s circuit closes
      vi.advanceTimersByTime(6_000);
      getSpy.mockResolvedValueOnce({
        data: makeNextDataHtml({
          samples: [{ identifier: "Tween-Creation", codeSample: "print('ok')" }],
        }),
      });
      const afterWait = await hydrateCodeSamples(makeEntry("AnotherTopic"));
      expect(afterWait.class.codeSamples[0]?.code).toBe("print('ok')");
      expect(getSpy).toHaveBeenCalledTimes(2);
    });

    it("falls back to inline markdown codeblocks when codeSamples is empty or network fails", async () => {
      const noYamlSamples = makeEntry("task", {
        kind: "library",
        identifiers: [],
        description: "Run code later:\n```luau\ntask.delay(1, function()\n  print('hi')\nend)\n```",
      });

      const hydratedInline = await hydrateCodeSamples(noYamlSamples);
      expect(getSpy).not.toHaveBeenCalled();
      expect(hydratedInline.class.codeSamples).toHaveLength(1);
      expect(hydratedInline.class.codeSamples[0]?.code).toContain("task.delay(1");

      // Also falls back when YAML had sample IDs but Creator Hub errored
      getSpy.mockRejectedValueOnce(makeAxiosStatusError(500));
      const withYamlAndInline = makeEntry("CFrame", {
        kind: "datatype",
        identifiers: ["CFrame-Sample"],
        description: "Example:\n```luau\nlocal cf = CFrame.new(0, 5, 0)\n```",
      });
      const fallbackResult = await hydrateCodeSamples(withYamlAndInline);
      expect(fallbackResult.class.codeSamples).toHaveLength(2);
      expect(fallbackResult.class.codeSamples[1]?.code).toBe("local cf = CFrame.new(0, 5, 0)");
    });

    it("skips network completely when samples are already hydrated or kind is missing", async () => {
      const alreadyHydrated = makeEntry("Part", { preHydratedCode: "Instance.new('Part')" });
      const sameRef = await hydrateCodeSamples(alreadyHydrated);
      expect(sameRef).toBe(alreadyHydrated);
      expect(getSpy).not.toHaveBeenCalled();

      const missingKind = makeEntry("LegacyCachedEntry", { kind: undefined });
      const graceful = await hydrateCodeSamples(missingKind);
      expect(getSpy).not.toHaveBeenCalled();
      expect(graceful.class.codeSamples[0]?.code).toBe("");
    });
  });
});
