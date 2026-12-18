/**
 * Listener wiring for the browser relay: the single `Bun.serve` config owns
 * both the HTTP policy and the relay's WebSocket policy, the relay branch runs
 * before Hono delegation, and `servedPagePorts()` is the one served-port
 * source (live + replaced while its window is open).
 *
 * `Bun.serve` is faked: no socket is bound. The relay branch's full behavior
 * (Origin, scope, upgrade) is covered by relay-upgrade.test.ts and the real
 * stream by the integration suite.
 */
import { describe, expect, it, jest } from "bun:test";
import {
  BROWSER_RELAY_PATH,
  RELAY_BACKPRESSURE_LIMIT,
  RELAY_MAX_PAYLOAD_LENGTH,
  RELAY_WS_IDLE_TIMEOUT_S,
  type RelaySocketData,
} from "@/services/browser/relay.ts";
import {
  bindBootPort,
  initListenerFetch,
  REPLACED_PORT_TRUST_WINDOW_MS,
  restartListener,
  servedPagePorts,
} from "@/services/server-listener.ts";

const TEST_PORT = 45_390;

/** The subset of the `Bun.serve` config this test inspects. */
interface CapturedServeConfig {
  hostname?: string;
  port: number;
  idleTimeout?: number;
  fetch: (
    request: Request,
    server: { upgrade(request: Request, options: { data: RelaySocketData }): boolean },
  ) => Response | undefined | Promise<Response | undefined>;
  websocket?: {
    idleTimeout?: number;
    sendPings?: boolean;
    maxPayloadLength?: number;
    backpressureLimit?: number;
    open?: unknown;
    message?: unknown;
    close?: unknown;
  };
}

let captured: CapturedServeConfig | null = null;

describe("listener relay wiring", () => {
  it("has no served ports before a listener is bound", () => {
    expect(servedPagePorts()).toEqual([]);
  });

  it("configures both the HTTP and the WebSocket policy on one listener", () => {
    const realServe = Bun.serve;
    (Bun as unknown as { serve: unknown }).serve = (config: CapturedServeConfig) => {
      captured = config;
      return {
        port: config.port,
        stop: () => Promise.resolve(),
        fetch: () => Promise.resolve(new Response()),
      } as unknown as ReturnType<typeof Bun.serve>;
    };
    try {
      initListenerFetch(async () => new Response("app"));
      bindBootPort(TEST_PORT);
    } finally {
      (Bun as unknown as { serve: unknown }).serve = realServe;
    }

    expect(captured?.hostname).toBe("127.0.0.1");
    expect(captured?.port).toBe(TEST_PORT);
    // HTTP and WebSocket idle timeouts are deliberately separate.
    expect(captured?.idleTimeout).toBe(240);
    expect(captured?.websocket?.idleTimeout).toBe(RELAY_WS_IDLE_TIMEOUT_S);
    expect(captured?.websocket?.sendPings).toBe(true);
    expect(captured?.websocket?.maxPayloadLength).toBe(RELAY_MAX_PAYLOAD_LENGTH);
    expect(captured?.websocket?.backpressureLimit).toBe(RELAY_BACKPRESSURE_LIMIT);
    expect(typeof captured?.websocket?.open).toBe("function");
    expect(typeof captured?.websocket?.message).toBe("function");
    expect(typeof captured?.websocket?.close).toBe("function");
  });

  it("delegates non-relay paths to the app and refuses relay upgrades first", async () => {
    if (!captured) throw new Error("listener config was not captured");
    const upgrades: RelaySocketData[] = [];
    const server = {
      upgrade(_request: Request, options: { data: RelaySocketData }): boolean {
        upgrades.push(options.data);
        return true;
      },
    };

    const appResponse = await captured.fetch(
      new Request(`http://127.0.0.1:${TEST_PORT}/api/health`),
      server,
    );
    expect(await (appResponse as Response).text()).toBe("app");

    // No Origin: the relay refuses before touching scope or upgrading.
    const refused = await captured.fetch(
      new Request(`http://127.0.0.1:${TEST_PORT}${BROWSER_RELAY_PATH}?scopeKey=project:x`),
      server,
    );
    expect((refused as Response).status).toBe(403);
    expect(upgrades).toHaveLength(0);
  });

  it("includes the replaced port only while its trust window is open", async () => {
    jest.useFakeTimers();
    try {
      const result = await restartListener(TEST_PORT + 1);
      expect(result.restarted).toBe(true);
      expect(servedPagePorts()).toEqual([TEST_PORT + 1, TEST_PORT]);

      jest.advanceTimersByTime(REPLACED_PORT_TRUST_WINDOW_MS + 1);
      expect(servedPagePorts()).toEqual([TEST_PORT + 1]);
    } finally {
      jest.useRealTimers();
    }
  });
});
