/**
 * MCP manager lifecycle (Phase 4) — unit level, no real MCP servers.
 *
 * Covers reconnect bookkeeping seams (scheduleReconnect cap, timers, enabled
 * gating) through the manager's public connect/disconnect surface. All cases
 * use an always-failing STDIO command so connect() takes its error path in
 * ~100ms and the reconnect timers become the observable under test. No real
 * fixture server / DB seeding required: the MCP singleton's DB rows are the
 * tests' own createConfig rows (cleaned up in afterAll), and the isolated
 * DATA_DIR from tests/setup.ts guards the developer database.
 *
 * Note: `reconnectAttempts` is not observable through the public API; the cap
 * behavior (MAX_RECONNECT_ATTEMPTS = 5, one timer per failure, 5s delay) is
 * asserted behaviorally under fake time - exactly one pending timer per
 * failure, none after the cap, disconnect clears the timer.
 */
import { describe, it, expect, afterAll, jest } from "bun:test";
import { mcpManager } from "@/services/mcp/manager.ts";
import { logger } from "@/lib/logger.ts";

const BAD_COMMAND = "definitely-not-a-real-command-xyz";
const RECONNECT_DELAY_MS = 5000;
const MAX_RECONNECT_ATTEMPTS = 5;

// Captured before any test enables fake timers: real ticks are how the test
// waits for actual child-process failures while fake time owns the reconnect
// delays.
const realSetTimeout = globalThis.setTimeout.bind(globalThis);

async function realTick(ms = 5): Promise<void> {
  await new Promise<void>((resolve) => realSetTimeout(resolve, ms));
}

/** Polls a real condition (process events still run on real I/O under fake time). */
async function waitRealUntil(cond: () => boolean, label: string, tries = 400): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (cond()) return;
    await realTick();
  }
  throw new Error(`timed out waiting for ${label}`);
}

interface CreatedMcp {
  id: string;
  name: string;
}

const createdMcp: CreatedMcp[] = [];

async function createBadServer(
  name: string,
  overrides: { enabled?: boolean } = {},
): Promise<string> {
  const created = mcpManager.createConfig({
    name,
    transport: "stdio",
    command: BAD_COMMAND,
    args: [],
    enabled: overrides.enabled ?? true,
    autoConnect: false,
  });
  createdMcp.push({ id: created.id, name });
  await mcpManager.connect(created.id);
  for (let i = 0; i < 50; i++) {
    const st = mcpManager.getStatuses().find((s) => s.id === created.id);
    if (st?.status === "error") return created.id;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`bad server ${name} did not reach error state`);
}

afterAll(async () => {
  for (const entry of createdMcp) {
    await mcpManager.disconnect(entry.id);
  }
  await mcpManager.disconnectAll();
  for (const entry of createdMcp) {
    try {
      mcpManager.deleteConfig(entry.id);
    } catch {
      /* row already gone */
    }
  }
});

function statusOf(id: string): string {
  return mcpManager.getStatuses().find((s) => s.id === id)?.status ?? "missing";
}

function countReconnectsSince(cutoff: number, serverName: string): number {
  // NOTE: the "mcp" log scope is throttled (per-second token bucket,
  // logger.throttleCheck), so buffered entries understate actual reconnect
  // firings. Use this for UPPER-BOUND checks (<= N) and for "no reconnect
  // fired" (0) — a zero is still a valid read under throttling — never for
  // exact counts.
  return logger
    .getRecentEntries(cutoff)
    .filter(
      (e) => e.event === "mcp.operation" && e.op === "reconnect" && e.mcpServer === serverName,
    ).length;
}

describe("MCP reconnect bookkeeping (unit, no real server)", () => {
  it("caps at MAX_RECONNECT_ATTEMPTS: no reconnect timer after 5 failures", async () => {
    const id = await createBadServer("p4-cap");
    expect(statusOf(id)).toBe("error");
    expect(mcpManager.getPendingElicitation()).toBeUndefined();

    // Drop the real reconnect timer the first failure armed (and the attempt
    // counter with it), then drive the whole chain on fake time: each delay is
    // a timer this test advances, so the cap is decided by timer bookkeeping
    // instead of by how long the machine takes to run 25 seconds of sleeps.
    await mcpManager.disconnect(id);

    jest.useFakeTimers();
    try {
      void mcpManager.connect(id);
      await waitRealUntil(
        () => statusOf(id) === "error" && !mcpManager.hasInflightConnects(),
        "the first reconnect to be armed",
      );
      for (let attempt = 1; attempt <= MAX_RECONNECT_ATTEMPTS; attempt++) {
        // Exactly one reconnect timer is pending: the next attempt.
        expect(jest.getTimerCount()).toBe(1);
        jest.advanceTimersByTime(RECONNECT_DELAY_MS);
        await waitRealUntil(
          () => !mcpManager.hasInflightConnects(),
          `reconnect ${attempt} to settle`,
        );
        expect(statusOf(id)).toBe("error");
      }
      // The cap: after the fifth failure nothing is re-armed, and the settled
      // state survives arbitrary further time. A 6th timer would prove
      // unbounded re-scheduling.
      expect(jest.getTimerCount()).toBe(0);
      jest.advanceTimersByTime(RECONNECT_DELAY_MS * 10);
      expect(jest.getTimerCount()).toBe(0);
      expect(statusOf(id)).toBe("error");
    } finally {
      jest.useRealTimers();
    }
  }, 30000);

  it("disabling the server clears the pending reconnect timer (enabled gating)", async () => {
    const cutoff = logger.lastSeq;
    const id = await createBadServer("p4-gated");
    expect(statusOf(id)).toBe("error");
    // A reconnect timer is pending now; disconnect clears it.
    await mcpManager.disconnect(id);
    expect(statusOf(id)).toBe("disconnected");
    // Past the 5s delay: timer cleared, no resurrection attempt.
    await new Promise((r) => setTimeout(r, RECONNECT_DELAY_MS + 1000));
    expect(statusOf(id)).toBe("disconnected");
    // No reconnect log line after the disconnect — the timer was cleared.
    expect(countReconnectsSince(cutoff, "p4-gated")).toBe(0);

    // Enabled gating: while disabled, even a failed connect schedules no
    // timer (scheduleReconnect refuses on enabled=false).
    mcpManager.setEnabled(id, false);
    await mcpManager.connect(id);
    for (let i = 0; i < 50; i++) {
      if (statusOf(id) === "error" || statusOf(id) === "disconnected") break;
      await new Promise((r) => setTimeout(r, 200));
    }
    await new Promise((r) => setTimeout(r, RECONNECT_DELAY_MS + 1000));
    expect(countReconnectsSince(cutoff, "p4-gated")).toBe(0);
    mcpManager.setEnabled(id, true);
  }, 40000);

  it("repeated disconnect never re-enters reconnect bookkeeping", async () => {
    const cutoff = logger.lastSeq;
    const id = await createBadServer("p4-repeat-disc");
    await mcpManager.disconnect(id);
    expect(statusOf(id)).toBe("disconnected");
    // Second and third disconnects: no-throw, no throw, status stable.
    await mcpManager.disconnect(id);
    await mcpManager.disconnect(id);
    expect(statusOf(id)).toBe("disconnected");
    // No reconnect timer survives: status stays disconnected well past 5s.
    // (0 is the valid reading under log throttling: firings are at most what
    // was observed; an over-count beyond this would indicate a timer fired.)
    await new Promise((r) => setTimeout(r, RECONNECT_DELAY_MS + 1000));
    expect(statusOf(id)).toBe("disconnected");
    // No reconnect started after the first disconnect.
    expect(countReconnectsSince(cutoff, "p4-repeat-disc")).toBe(0);
  }, 30000);

  it("repeated manual connect stays bounded at the cap (no oscillation past 5 attempts)", async () => {
    // Connect (fails, timer #1), disconnect (timer cleared, counter reset),
    // reconnect: attempts restart from 1 — observation shows the cap holds.
    const cutoff = logger.lastSeq;
    const id = await createBadServer("p4-bounded-manual");
    await mcpManager.disconnect(id);
    expect(countReconnectsSince(cutoff, "p4-bounded-manual")).toBe(0);
    await mcpManager.connect(id);
    for (let i = 0; i < 50; i++) {
      if (statusOf(id) === "error") break;
      await new Promise((r) => setTimeout(r, 200));
    }
    expect(statusOf(id)).toBe("error");
    // The counter was reset on disconnect: the fresh capped chain must not
    // exceed MAX_RECONNECT_ATTEMPTS fires (upper bound; the "mcp" log scope
    // is throttled, so an over-count — not an under-count — is the cap
    // violation signal).
    const capWindowMs = MAX_RECONNECT_ATTEMPTS * RECONNECT_DELAY_MS + 5000;
    const start = Date.now();
    while (Date.now() - start < capWindowMs) {
      await new Promise((r) => setTimeout(r, 1000));
      if (statusOf(id) === "connected") break;
    }
    expect(countReconnectsSince(cutoff, "p4-bounded-manual")).toBeLessThanOrEqual(
      MAX_RECONNECT_ATTEMPTS,
    );
    await mcpManager.disconnect(id);
  }, 45000);
});
