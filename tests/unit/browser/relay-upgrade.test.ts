/**
 * Relay upgrade boundary: Origin policy, WorkspaceRef validation and scope
 * rejection.
 *
 * The handler is called directly with a fake `Bun.Server`-shaped object, so
 * these are real policy assertions without a socket. The served-port set is
 * supplied exactly as `server-listener.ts` supplies it (`servedPagePorts()`);
 * the replaced-port window itself is owned and tested by the listener.
 */
import { describe, expect, it } from "bun:test";
import {
  BROWSER_RELAY_PATH,
  handleBrowserRelayUpgrade,
  isAllowedRelayOrigin,
  type RelaySocketData,
  type RelayUpgradeServer,
} from "@/services/browser/relay.ts";
import { WorkbenchScopeError } from "@/services/workbench/scopeResolver.ts";

const SERVED_PORT = 3000;
const SERVED_ORIGIN = `http://localhost:${SERVED_PORT}`;

interface UpgradeRecorder {
  server: RelayUpgradeServer;
  upgrades: RelaySocketData[];
}

function upgradeRecorder(result = true): UpgradeRecorder {
  const upgrades: RelaySocketData[] = [];
  const server: RelayUpgradeServer = {
    upgrade(_request, options) {
      upgrades.push(options.data);
      return result;
    },
  };
  return { server, upgrades };
}

function relayRequest(query: string, origin?: string | null): Request {
  const headers = new Headers();
  if (origin !== undefined && origin !== null) headers.set("origin", origin);
  return new Request(`http://127.0.0.1:${SERVED_PORT}${BROWSER_RELAY_PATH}${query}`, { headers });
}

const VALID_SCOPE = "?scopeKey=project:folder-relay-unit";

describe("relay Origin policy", () => {
  it("accepts TBAi's own pages on a served port, in both host forms", () => {
    expect(isAllowedRelayOrigin(`http://localhost:${SERVED_PORT}`, [SERVED_PORT])).toBe(true);
    expect(isAllowedRelayOrigin(`http://127.0.0.1:${SERVED_PORT}`, [SERVED_PORT])).toBe(true);
  });

  it("accepts the replaced port while the listener still reports it", () => {
    const replacedPort = SERVED_PORT - 1;
    expect(
      isAllowedRelayOrigin(`http://localhost:${replacedPort}`, [SERVED_PORT, replacedPort]),
    ).toBe(true);
    // Outside the window the listener no longer supplies it.
    expect(isAllowedRelayOrigin(`http://localhost:${replacedPort}`, [SERVED_PORT])).toBe(false);
  });

  it("accepts the packaged webview origins with no loopback port at all", () => {
    for (const origin of [
      "http://app.localhost",
      "https://app.localhost",
      "app://localhost",
      "tauri://localhost",
    ]) {
      expect(isAllowedRelayOrigin(origin, [])).toBe(true);
    }
  });

  it("rejects a missing, empty, opaque or foreign Origin", () => {
    for (const origin of [
      null,
      "",
      "  ",
      "null",
      "https://evil.example",
      "http://localhost:3001",
    ]) {
      expect(isAllowedRelayOrigin(origin, [SERVED_PORT])).toBe(false);
    }
  });
});

describe("relay upgrade boundary", () => {
  it("refuses an upgrade with no Origin header before any scope work", async () => {
    const { server, upgrades } = upgradeRecorder();

    const response = await handleBrowserRelayUpgrade(relayRequest(VALID_SCOPE), server, {
      servedPorts: [SERVED_PORT],
      resolveScope: async () => {
        throw new Error("scope must not be consulted");
      },
    });

    expect(response?.status).toBe(403);
    expect(upgrades).toHaveLength(0);
  });

  it("refuses a foreign Origin even with a valid scope", async () => {
    const { server, upgrades } = upgradeRecorder();

    const response = await handleBrowserRelayUpgrade(
      relayRequest(VALID_SCOPE, "https://evil.example"),
      server,
      { servedPorts: [SERVED_PORT], resolveScope: async () => "root" },
    );

    expect(response?.status).toBe(403);
    expect(upgrades).toHaveLength(0);
  });

  it("upgrades a served Origin and a valid scope, carrying identity only", async () => {
    const { server, upgrades } = upgradeRecorder();

    const response = await handleBrowserRelayUpgrade(
      relayRequest(VALID_SCOPE, SERVED_ORIGIN),
      server,
      { servedPorts: [SERVED_PORT], resolveScope: async () => "C:\\secret\\root" },
    );

    expect(response).toBeUndefined();
    expect(upgrades).toHaveLength(1);
    expect(upgrades[0]?.ref).toEqual({ kind: "project", folderId: "folder-relay-unit" });
    expect(upgrades[0]?.scopeKey).toBe("project:folder-relay-unit");
    expect(upgrades[0]?.connection).toBeNull();
    // The resolved root is internal: no path, port or session name crosses.
    const serialized = JSON.stringify(upgrades[0]);
    expect(serialized).not.toContain("secret");
    expect(serialized).not.toContain("root");
  });

  it.each([
    ["a missing scopeKey", ""],
    ["an unknown kind", "?scopeKey=browser:thing"],
    ["an empty id", "?scopeKey=project:"],
    ["a key with no separator", "?scopeKey=project"],
  ])("answers 400 for %s", async (_label, query) => {
    const { server, upgrades } = upgradeRecorder();

    const response = await handleBrowserRelayUpgrade(relayRequest(query, SERVED_ORIGIN), server, {
      servedPorts: [SERVED_PORT],
    });

    expect(response?.status).toBe(400);
    expect(upgrades).toHaveLength(0);
  });

  it("refuses an unknown scope through the real read-only resolver", async () => {
    const { server, upgrades } = upgradeRecorder();

    const response = await handleBrowserRelayUpgrade(
      relayRequest(`?scopeKey=project:${crypto.randomUUID()}`, SERVED_ORIGIN),
      server,
      { servedPorts: [SERVED_PORT] },
    );

    expect(response?.status).toBe(403);
    expect(upgrades).toHaveLength(0);
  });

  it("refuses an unavailable scope with the same typed rejection", async () => {
    const { server } = upgradeRecorder();

    const response = await handleBrowserRelayUpgrade(
      relayRequest(VALID_SCOPE, SERVED_ORIGIN),
      server,
      {
        servedPorts: [SERVED_PORT],
        resolveScope: async () => {
          throw new WorkbenchScopeError(
            "folder_unavailable",
            "project:folder-relay-unit",
            "unavailable",
          );
        },
      },
    );

    expect(response?.status).toBe(403);
  });

  it("answers 503, never 403, when the resolver itself fails", async () => {
    const { server, upgrades } = upgradeRecorder();

    const response = await handleBrowserRelayUpgrade(
      relayRequest(VALID_SCOPE, SERVED_ORIGIN),
      server,
      {
        servedPorts: [SERVED_PORT],
        resolveScope: async () => {
          throw new Error("database unavailable");
        },
      },
    );

    expect(response?.status).toBe(503);
    expect(await response?.text()).toBe("scope_resolution_failed");
    expect(upgrades).toHaveLength(0);
  });

  it("answers 400 when Bun refuses the upgrade itself", async () => {
    const { server } = upgradeRecorder(false);

    const response = await handleBrowserRelayUpgrade(
      relayRequest(VALID_SCOPE, SERVED_ORIGIN),
      server,
      { servedPorts: [SERVED_PORT], resolveScope: async () => "root" },
    );

    expect(response?.status).toBe(400);
  });
});
