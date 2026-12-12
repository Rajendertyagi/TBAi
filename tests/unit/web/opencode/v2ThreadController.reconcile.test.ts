/**
 * Stale-running reconciliation (missed terminal SSE recovery).
 *
 * OpenCode's SSE is live-only: a dropped terminal event leaves the UI
 * "running" forever. The controller now probes authoritative activity
 * after turn silence / wake / cancel and settles only from fresh reads
 * with clean guards. These cases drive the real controller through the
 * shared harness; only the backend activity read is replaced.
 */
import { describe, expect, it } from "bun:test";
import type { V2Event } from "@opencode/client";
import {
  createV2ThreadController,
  type V2ThreadController,
} from "@web/features/opencode/v2ThreadController.ts";
import type { V2ActivityState } from "@web/features/opencode/v2Types.ts";
import {
  LIVE_ASSISTANT_MESSAGE_ID,
  PERMISSION,
  SESSION_ID,
  createClient,
  createGeneration,
  deferred,
  waitForState,
  type FakeGeneration,
  type GenerationOptions,
} from "@web/testing/opencode/v2ThreadControllerHarness";

const CONVERSATION_ID = "conv_reconcile_test";

function executionStarted(seq: number): V2Event {
  return {
    id: `evt_exec_started_${seq}`,
    created: 10,
    type: "session.execution.started",
    durable: { aggregateID: SESSION_ID, seq, version: 1 },
    data: { sessionID: SESSION_ID },
  } as V2Event;
}

function statusBusy(seq: number): V2Event {
  return {
    id: `evt_status_busy_${seq}`,
    created: 11,
    type: "session.status",
    durable: { aggregateID: SESSION_ID, seq, version: 1 },
    data: { sessionID: SESSION_ID, status: { type: "busy" } },
  } as V2Event;
}

interface Mounted {
  controller: V2ThreadController;
  generation: FakeGeneration;
  activityCalls: Array<{ conversationId: string; sessionId: string }>;
}

async function mountStuck(
  fetchActivity: (call: number) => Promise<V2ActivityState>,
  generationOptions: GenerationOptions = {},
): Promise<Mounted> {
  const generation = createGeneration(1, generationOptions);
  const activityCalls: Mounted["activityCalls"] = [];
  const controller = createV2ThreadController(
    createClient([generation]),
    {
      reconcileSilenceDelaysMs: [30, 60, 120],
      postCancelProbeDelayMs: 10,
    },
    {
      conversationId: CONVERSATION_ID,
      fetchActivity: async (input) => {
        activityCalls.push({ conversationId: input.conversationId, sessionId: input.sessionId });
        return fetchActivity(activityCalls.length);
      },
    },
  );
  await controller.awaitReady();
  generation.events.emit(executionStarted(10));
  await waitForState(controller, (s) => s.execution.type === "executing");
  await waitForState(controller, () => controller.getProjection().hasActiveSessionWork);
  return { controller, generation, activityCalls };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls an external counter (probe calls don't notify controller subscribers). */
async function waitForCondition(predicate: () => boolean, budgetMs = 10000): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(10);
  }
  return predicate();
}

function textStarted(seq: number): V2Event {
  return {
    id: `evt_text_started_${seq}`,
    created: 20,
    type: "session.text.started",
    durable: { aggregateID: SESSION_ID, seq, version: 1 },
    data: { sessionID: SESSION_ID, assistantMessageID: LIVE_ASSISTANT_MESSAGE_ID, ordinal: 0 },
  } as V2Event;
}

function textDelta(): V2Event {
  return {
    id: "evt_text_delta_reconcile",
    created: 21,
    type: "session.text.delta",
    data: {
      sessionID: SESSION_ID,
      assistantMessageID: LIVE_ASSISTANT_MESSAGE_ID,
      ordinal: 0,
      delta: "partial reply",
    },
  } as V2Event;
}

describe("stale-running reconciliation", () => {
  it("settles idle when the silence probe definitively reports not-running", async () => {
    const mounted = await mountStuck(async (call) => (call === 1 ? "running" : "not-running"));
    try {
      await waitForState(mounted.controller, (s) => s.execution.type === "idle");
      expect(mounted.controller.getProjection().hasActiveSessionWork).toBe(false);
      expect(mounted.controller.getState().activity).toBe("not-running");
      expect(mounted.activityCalls.length).toBeGreaterThanOrEqual(2);
    } finally {
      mounted.controller.dispose();
    }
  }, 30000);

  it("never settles while a permission is pending (Stop stays available)", async () => {
    const mounted = await mountStuck(async (call) => (call === 1 ? "running" : "not-running"), {
      permissionList: async () => [PERMISSION],
    });
    try {
      await waitForState(mounted.controller, (s) => s.permissions.length > 0);
      await sleep(250);
      const projection = mounted.controller.getProjection();
      expect(projection.waitingForUser).toBe(true);
      expect(projection.primaryStatus).toBe("waiting-for-approval");
      expect(projection.composerStopAvailable).toBe(true);
      expect(mounted.controller.getState().execution.type).toBe("executing");
    } finally {
      mounted.controller.dispose();
    }
  }, 30000);

  it("keeps running state when the probe answers unknown", async () => {
    const mounted = await mountStuck(async (call) => (call === 1 ? "running" : "unknown"));
    try {
      await sleep(250);
      expect(mounted.controller.getState().execution.type).toBe("executing");
      expect(mounted.controller.getProjection().hasActiveSessionWork).toBe(true);
    } finally {
      mounted.controller.dispose();
    }
  }, 30000);

  it("does not settle when the history re-read fails", async () => {
    let historyCalls = 0;
    const mounted = await mountStuck(async (call) => (call === 1 ? "running" : "not-running"), {
      historyList: async () => {
        historyCalls += 1;
        if (historyCalls > 1) throw new Error("history read failed");
        return { data: [], cursor: {} };
      },
    });
    try {
      await sleep(300);
      expect(mounted.controller.getState().execution.type).toBe("executing");
    } finally {
      mounted.controller.dispose();
    }
  }, 30000);

  it("does not settle when a new execution event lands during the probe", async () => {
    const pending = deferred<V2ActivityState>();
    const mounted = await mountStuck(async (call) => {
      if (call === 1) return "running";
      // Later probes report running: only the stale call-2 result is
      // dropped; a fresh not-running would legitimately settle.
      if (call > 2) return "running";
      return pending.promise;
    });
    try {
      // Silence probe is in flight (call 2 pending). A live busy status
      // bumps the activity revision, so the probe result must be dropped.
      expect(await waitForCondition(() => mounted.activityCalls.length >= 2)).toBe(true);
      mounted.generation.events.emit(statusBusy(11));
      await sleep(80);
      pending.resolve("not-running");
      await sleep(250);
      expect(mounted.controller.getState().execution.type).toBe("executing");
    } finally {
      mounted.controller.dispose();
    }
  }, 30000);

  it("settles interrupted (not fake success) after cancel with an incomplete reply", async () => {
    const mounted = await mountStuck(async (call) => (call === 1 ? "running" : "not-running"), {
      historyList: async () => ({
        data: [
          {
            id: LIVE_ASSISTANT_MESSAGE_ID,
            time: { created: 20 },
            type: "assistant" as const,
            agent: "build",
            model: { id: "test-model", providerID: "test-provider" },
            content: [{ type: "text" as const, text: "" }],
          },
        ],
        cursor: {},
      }),
    });
    try {
      mounted.generation.events.emit(textStarted(11));
      mounted.generation.events.emit(textDelta());
      await waitForState(mounted.controller, (s) => s.execution.type === "streaming");

      await mounted.controller.stopComposer();
      await waitForState(mounted.controller, (s) => s.execution.type === "error");
      const state = mounted.controller.getState();
      expect(state.execution.type).toBe("error");
      if (state.execution.type === "error") {
        expect(state.execution.assistantMessageId).toBe(LIVE_ASSISTANT_MESSAGE_ID);
      }
      expect(mounted.controller.getProjection().hasActiveSessionWork).toBe(false);
    } finally {
      mounted.controller.dispose();
    }
  }, 30000);

  it("joins concurrent triggers into one probe", async () => {
    const mounted = await mountStuck(async (call) => (call === 1 ? "running" : "not-running"));
    try {
      // Cancel probe (~10ms) and silence probe (~30ms) overlap: the
      // second trigger joins the in-flight reconcile instead of probing
      // again. Hydration consumed call 1; exactly one more may follow.
      await mounted.controller.stopComposer();
      await sleep(300);
      expect(mounted.activityCalls.length).toBe(2);
    } finally {
      mounted.controller.dispose();
    }
  }, 30000);

  it("does not settle after dispose while a probe is in flight", async () => {
    const pending = deferred<V2ActivityState>();
    const mounted = await mountStuck(async (call) => {
      if (call === 1) return "running";
      return pending.promise;
    });
    expect(await waitForCondition(() => mounted.activityCalls.length >= 2)).toBe(true);
    mounted.controller.dispose();
    pending.resolve("not-running");
    await sleep(150);
    expect(mounted.controller.getState().execution.type).toBe("executing");
    expect(mounted.activityCalls.length).toBe(2);
  }, 30000);
});
