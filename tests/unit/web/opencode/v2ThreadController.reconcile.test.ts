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
  type V2ThreadControllerConfig,
} from "@web/features/opencode/v2ThreadController.ts";
import type { V2ActivityState } from "@web/features/opencode/v2Types.ts";
import {
  EMPTY_HISTORY,
  LIVE_ASSISTANT_MESSAGE_ID,
  PERMISSION,
  SESSION_ID,
  USER_MESSAGE,
  createClient,
  createGeneration,
  deferred,
  userInbox,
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

function statusBusy(seq: number, sessionId: string = SESSION_ID): V2Event {
  return {
    id: `evt_status_busy_${seq}`,
    created: 11,
    type: "session.status",
    durable: { aggregateID: sessionId, seq, version: 1 },
    data: { sessionID: sessionId, status: { type: "busy" } },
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
  controllerConfig: Partial<V2ThreadControllerConfig> = {},
): Promise<Mounted> {
  const generation = createGeneration(1, generationOptions);
  const activityCalls: Mounted["activityCalls"] = [];
  const controller = createV2ThreadController(
    createClient([generation]),
    {
      reconcileSilenceDelaysMs: [30, 60, 120],
      postCancelProbeDelayMs: 10,
      ...controllerConfig,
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

  it("joins concurrent triggers into one pending probe", async () => {
    const pending = deferred<V2ActivityState>();
    let historyReads = 0;
    const mounted = await mountStuck(
      async (call) => {
        if (call === 1) return "running";
        if (call === 2) return pending.promise;
        return "running";
      },
      {
        historyList: async () => {
          historyReads += 1;
          return EMPTY_HISTORY;
        },
      },
    );
    try {
      // The cancel probe starts first and stays pending; the silence
      // trigger fires while it is in flight and must join it, not probe
      // again.
      const stopping = mounted.controller.stopComposer();
      expect(await waitForCondition(() => mounted.activityCalls.length >= 2)).toBe(true);
      await sleep(80);
      expect(mounted.activityCalls.length).toBe(2);
      pending.resolve("not-running");
      await stopping;
      await waitForState(mounted.controller, (s) => s.execution.type === "idle");
      expect(mounted.activityCalls.length).toBe(2);
      // One hydration history read + one settle read, never one per trigger.
      expect(historyReads).toBe(2);
    } finally {
      mounted.controller.dispose();
    }
  }, 30000);

  it("grows the silence backoff along the 20/30/60/120 ladder", async () => {
    const callTimes: number[] = [];
    const mounted = await mountStuck(
      async () => {
        callTimes.push(Date.now());
        return "running";
      },
      {},
      { reconcileSilenceDelaysMs: [20, 30, 60, 120] },
    );
    try {
      expect(await waitForCondition(() => callTimes.length >= 5)).toBe(true);
      // callTimes[0] is the hydration probe; the ladder starts after it.
      expect(callTimes[2] - callTimes[1]).toBeGreaterThanOrEqual(25);
      expect(callTimes[3] - callTimes[2]).toBeGreaterThanOrEqual(50);
      expect(callTimes[4] - callTimes[3]).toBeGreaterThanOrEqual(100);
    } finally {
      mounted.controller.dispose();
    }
  }, 30000);

  it("resets the backoff only for this session's turn events", async () => {
    const callTimes: number[] = [];
    const mounted = await mountStuck(
      async () => {
        callTimes.push(Date.now());
        return "running";
      },
      {},
      { reconcileSilenceDelaysMs: [20, 500] },
    );
    try {
      // The second probe is scheduled 500ms out.
      expect(await waitForCondition(() => callTimes.length >= 3)).toBe(true);
      // Another session's event on the shared stream is not this turn's
      // activity: the ladder must not restart for it.
      mounted.generation.events.emit(statusBusy(20, "ses_other"));
      await sleep(120);
      expect(callTimes.length).toBe(3);
      // This session's event does restart it.
      const resetAt = Date.now();
      mounted.generation.events.emit(statusBusy(21));
      expect(await waitForCondition(() => callTimes.length >= 4)).toBe(true);
      expect(callTimes[3] - resetAt).toBeLessThan(200);
    } finally {
      mounted.controller.dispose();
    }
  }, 30000);

  it("does not settle while a cancellation intent awaits its interrupt response", async () => {
    const interrupt = deferred<{ interrupted: boolean }>();
    const mounted = await mountStuck(async (call) => (call === 1 ? "running" : "not-running"), {
      interrupt: () => interrupt.promise,
    });
    try {
      const stopping = mounted.controller.stopComposer();
      // The intent stays target-resolved while the interrupt is in flight:
      // a not-running probe must not settle over it.
      await sleep(200);
      expect(mounted.controller.getState().execution.type).toBe("executing");
      interrupt.resolve({ interrupted: true });
      await stopping;
      // Once the response lands the post-cancel probe reads the idle
      // session and settles.
      await waitForState(mounted.controller, (s) => s.execution.type === "idle");
    } finally {
      mounted.controller.dispose();
    }
  }, 30000);

  it("does not settle when the auxiliary read fails, and settles after it recovers", async () => {
    let permissionReads = 0;
    const mounted = await mountStuck(async (call) => (call === 1 ? "running" : "not-running"), {
      permissionList: async () => {
        permissionReads += 1;
        if (permissionReads >= 2 && permissionReads <= 3) {
          throw new Error("permission read failed");
        }
        return [];
      },
    });
    try {
      // Two failed probe reads: unavailable is not proof that nothing is
      // pending, so the turn stays running.
      await sleep(150);
      expect(mounted.controller.getState().execution.type).toBe("executing");
      // Every settle attempt re-reads the pending sets; the next one
      // succeeds and settles.
      await waitForState(mounted.controller, (s) => s.execution.type === "idle");
      expect(permissionReads).toBeGreaterThanOrEqual(4);
    } finally {
      mounted.controller.dispose();
    }
  }, 30000);

  it("serializes the auxiliary resync with the probe's forced re-read", async () => {
    const slowRead = deferred<void>();
    const order: string[] = [];
    let permissionReads = 0;
    const mounted = await mountStuck(async (call) => (call === 1 ? "running" : "not-running"), {
      permissionList: async () => {
        permissionReads += 1;
        if (permissionReads === 2) {
          order.push("resync-start");
          await slowRead.promise;
          order.push("resync-end");
        } else if (permissionReads === 3) {
          order.push("probe-read");
        }
        return [];
      },
    });
    try {
      const resync = mounted.controller.resyncAuxiliary();
      expect(await waitForCondition(() => permissionReads === 2)).toBe(true);
      // The silence probe fires while the resync holds the authoritative
      // slot: it queues behind it instead of issuing a concurrent read.
      await sleep(80);
      expect(permissionReads).toBe(2);
      slowRead.resolve();
      await resync;
      await waitForState(mounted.controller, (s) => s.execution.type === "idle");
      // The probe's own read runs only after the resync finished.
      expect(permissionReads).toBe(3);
      expect(order).toEqual(["resync-start", "resync-end", "probe-read"]);
    } finally {
      mounted.controller.dispose();
    }
  }, 30000);

  it("re-reads the pending sets before settling: a permission created after hydration blocks it", async () => {
    let permissionReads = 0;
    const mounted = await mountStuck(async (call) => (call === 1 ? "running" : "not-running"), {
      permissionList: async () => {
        permissionReads += 1;
        // The hydration snapshot is empty; the probe's forced re-read
        // discovers the permission that arrived after it.
        return permissionReads === 1 ? [] : [PERMISSION];
      },
    });
    try {
      await waitForCondition(() => mounted.controller.getState().permissions.length > 0);
      await sleep(150);
      expect(mounted.controller.getState().execution.type).toBe("executing");
      expect(permissionReads).toBeGreaterThan(1);
    } finally {
      mounted.controller.dispose();
    }
  }, 30000);

  it("settles idle from a completed snapshot even while live parts stream", async () => {
    const mounted = await mountStuck(async (call) => (call === 1 ? "running" : "not-running"), {
      historyList: async () => ({
        data: [
          {
            id: LIVE_ASSISTANT_MESSAGE_ID,
            time: { created: 20, completed: 25 },
            type: "assistant" as const,
            agent: "build",
            model: { id: "test-model", providerID: "test-provider" },
            content: [{ type: "text" as const, text: "done" }],
          },
        ],
        cursor: {},
      }),
    });
    try {
      mounted.generation.events.emit(textStarted(11));
      mounted.generation.events.emit(textDelta());
      await waitForState(mounted.controller, (s) => s.execution.type === "streaming");
      // The live part is still open, but the snapshot says the turn
      // completed: that is success, not an interruption.
      await waitForState(mounted.controller, (s) => s.execution.type === "idle");
    } finally {
      mounted.controller.dispose();
    }
  }, 30000);

  it("keeps the running state when the activity probe throws", async () => {
    const mounted = await mountStuck(async (call) => {
      if (call === 1) return "running";
      throw new Error("activity read failed");
    });
    try {
      await sleep(200);
      expect(mounted.controller.getState().execution.type).toBe("executing");
      expect(mounted.controller.getState().activity).toBe("running");
      expect(mounted.controller.getProjection().hasActiveSessionWork).toBe(true);
    } finally {
      mounted.controller.dispose();
    }
  }, 30000);

  it("does not settle while a prompt submission is pending", async () => {
    const admission = deferred<ReturnType<typeof userInbox>>();
    const mounted = await mountStuck(async (call) => (call === 1 ? "running" : "not-running"));
    mounted.generation.setPromptHandler(() => admission.promise);
    try {
      const sending = mounted.controller.sendMessage(USER_MESSAGE);
      expect(
        await waitForCondition(
          () => mounted.controller.getProjection().pendingLifecycle.submissionPending,
        ),
      ).toBe(true);
      // Several not-running probes fire while admission is unproven.
      await sleep(200);
      expect(mounted.controller.getState().execution.type).toBe("executing");
      admission.resolve(userInbox("inbox_prompt_guard", "steer"));
      await sending;
    } finally {
      mounted.controller.dispose();
    }
  }, 30000);

  it("reuses the reconnect hydration's probe instead of re-reading", async () => {
    const first = createGeneration(1);
    let historyReads = 0;
    const second = createGeneration(2, {
      historyList: async () => {
        historyReads += 1;
        return EMPTY_HISTORY;
      },
    });
    let activityCalls = 0;
    const controller = createV2ThreadController(
      createClient([first, second]),
      // Keep the silence ladder out of this case: only the hydration probe
      // may settle here.
      { reconcileSilenceDelaysMs: [5000] },
      {
        conversationId: CONVERSATION_ID,
        fetchActivity: async () => {
          activityCalls += 1;
          return activityCalls === 1 ? "running" : "not-running";
        },
      },
    );
    try {
      await controller.awaitReady();
      first.events.emit(executionStarted(10));
      await waitForState(controller, (s) => s.execution.type === "executing");
      await controller.retry();
      await waitForState(controller, (s) => s.execution.type === "idle");
      expect(activityCalls).toBe(2);
      // The reconnect hydration's history read is the settle read: fresh
      // auxiliary + history means no second read.
      expect(historyReads).toBe(1);
      expect(controller.getState().activity).toBe("not-running");
    } finally {
      controller.dispose();
    }
  }, 30000);

  it("drops an in-flight probe when the attempt is replaced", async () => {
    const first = createGeneration(1);
    const second = createGeneration(2);
    const pending = deferred<V2ActivityState>();
    let calls = 0;
    const controller = createV2ThreadController(
      createClient([first, second]),
      { reconcileSilenceDelaysMs: [20, 20] },
      {
        conversationId: CONVERSATION_ID,
        fetchActivity: async () => {
          calls += 1;
          if (calls === 1) return "running";
          if (calls === 2) return pending.promise;
          return "running";
        },
      },
    );
    try {
      await controller.awaitReady();
      first.events.emit(executionStarted(10));
      await waitForState(controller, (s) => s.execution.type === "executing");
      expect(await waitForCondition(() => calls >= 2)).toBe(true);
      // Replace the attempt while its probe is in flight.
      await controller.retry();
      pending.resolve("not-running");
      await sleep(100);
      expect(controller.getState().execution.type).toBe("executing");
      expect(controller.getState().activity).toBe("running");
    } finally {
      controller.dispose();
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
