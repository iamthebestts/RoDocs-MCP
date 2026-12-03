import http from "node:http";
import type https from "node:https";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { RateLimiter } from "../../scheduler/rate-limiter.js";
import { devForumClient, setupRateLimiter } from "../http.js";

describe("devForum http client", () => {
  it("registers socket hygiene listeners on the https and http agents", () => {
    const httpsAgent = devForumClient.defaults.httpsAgent as https.Agent;
    const httpAgent = devForumClient.defaults.httpAgent as http.Agent;
    expect(httpsAgent.listenerCount("free")).toBeGreaterThan(0);
    expect(httpsAgent.listenerCount("socket")).toBeGreaterThan(0);
    expect(httpAgent.listenerCount("free")).toBeGreaterThan(0);
    expect(httpAgent.listenerCount("socket")).toBeGreaterThan(0);
  });

  it("does not emit MaxListenersExceededWarning under keep-alive reuse", async () => {
    let maxListenerWarnings = 0;
    const originalEmitWarning = process.emitWarning.bind(process);
    process.emitWarning = ((warning: string | Error, ...args: unknown[]) => {
      const message = typeof warning === "string" ? warning : warning.message;
      if (message.includes("MaxListenersExceededWarning")) {
        maxListenerWarnings++;
      }
      return originalEmitWarning(warning as never, ...(args as never[]));
    }) as typeof process.emitWarning;

    const server = http.createServer((_req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.end('{"ok":true}');
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const { port } = server.address() as AddressInfo;

    setupRateLimiter(new RateLimiter(1000));

    try {
      const urls = Array.from({ length: 15 }, (_, i) => `http://127.0.0.1:${port}/get?n=${i}`);
      await Promise.all(urls.map((url) => devForumClient.get(url)));
      expect(maxListenerWarnings).toBe(0);
    } finally {
      process.emitWarning = originalEmitWarning;
      setupRateLimiter(new RateLimiter(2));
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
  });
});
