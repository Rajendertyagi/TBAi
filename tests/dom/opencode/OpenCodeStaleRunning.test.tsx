/**
 * Stale-running recovery at the RUNTIME level.
 *
 * The unit suite proves the controller's decisions; this suite proves they
 * reach the surfaces a reader sees: the assistant-ui runtime adapter built by
 * `createV2RuntimeStoreFactory`, the real `OpenCodePrimaryStatus`, and the
 * composer's Stop/Send affordances. The controller is the real one, driven by
 * the shared fake generation; nothing here mocks the projection.
 */
import { afterEach, describe, expect, it } from "bun:test";
import type { V2Event } from "@opencode/client";
import { act, useMemo, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  AssistantRuntimeProvider,
  useAuiState,
  useExternalStoreRuntime,
} from "@assistant-ui/react";
import {
  createV2ThreadController,
  type V2ThreadController,
  type V2ThreadControllerConfig,
} from "@web/features/opencode/v2ThreadController.ts";
import { createV2RuntimeStoreFactory } from "@web/features/opencode/v2RuntimeStore.ts";
import { useOptionalV2RuntimeExtras } from "@web/features/opencode/v2RuntimeExtras.ts";
import { OpenCodePrimaryStatus } from "@web/features/opencode/OpenCodePrimaryStatus.tsx";
import type { V2ActivityState } from "@web/features/opencode/v2Types.ts";
import {
  EMPTY_HISTORY,
  LIVE_ASSISTANT_MESSAGE_ID,
  PERMISSION,
  SESSION_ID,
  createClient,
  createGeneration,
  deferred,
  type FakeGeneration,
  type GenerationOptions,
} from "@web/testing/opencode/v2ThreadControllerHarness";

const CONVERSATION_ID = "conv_dom_reconcile";

function executionStarted(seq: number): V2Event {
  return {
    id: `evt_dom_exec_started_${seq}`,
    created: 10,
    type: "session.execution.started",
    durable: { aggregateID: SESSION_ID, seq, version: 1 },
    data: { sessionID: SESSION_ID },
  } as V2Event;
}

function statusBusy(seq: number): V2Event {
  return {
    id: `evt_dom_status_busy_${seq}`,
    created: 11,
    type: "session.status",
    durable: { aggregateID: SESSION_ID, seq, version: 1 },
    data: { sessionID: SESSION_ID, status: { type: "busy" } },
  } as V2Event;
}

function textStarted(seq: number): V2Event {
  return {
    id: `evt_dom_text_started_${seq}`,
    created: 20,
    type: "session.text.started",
    durable: { aggregateID: SESSION_ID, seq, version: 1 },
    data: { sessionID: SESSION_ID, assistantMessageID: LIVE_ASSISTANT_MESSAGE_ID, ordinal: 0 },
  } as V2Event;
}

function textDelta(): V2Event {
  return {
    id: "evt_dom_text_delta",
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

/**
 * A running reasoning part, which is what the primary renders as
 * "Thinking…". Plain streaming text deliberately renders NO primary row
 * (`activityFromParts` returns null for visible text), so this is the honest
 * way to have an active-turn pill on screen.
 */
function reasoningStarted(seq: number): V2Event {
  return {
    id: `evt_dom_reasoning_started_${seq}`,
    created: 22,
    type: "session.reasoning.started",
    durable: { aggregateID: SESSION_ID, seq, version: 1 },
    data: { sessionID: SESSION_ID, assistantMessageID: LIVE_ASSISTANT_MESSAGE_ID, ordinal: 1 },
  } as V2Event;
}

function reasoningDelta(): V2Event {
  return {
    id: "evt_dom_reasoning_delta",
    created: 23,
    type: "session.reasoning.delta",
    data: {
      sessionID: SESSION_ID,
      assistantMessageID: LIVE_ASSISTANT_MESSAGE_ID,
      ordinal: 1,
      delta: "thinking",
    },
  } as V2Event;
}

/** The real runtime store, the real primary status, and the composer controls. */
function Scene({ controller }: { controller: V2ThreadController }) {
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );
  const projection = useSyncExternalStore(
    controller.subscribe,
    controller.getProjection,
    controller.getProjection,
  );
  const buildStore = useMemo(
    () => createV2RuntimeStoreFactory(controller, CONVERSATION_ID),
    [controller],
  );
  const adapter = useMemo(() => buildStore(state, projection), [buildStore, state, projection]);
  const runtime = useExternalStoreRuntime(adapter);
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Probe />
    </AssistantRuntimeProvider>
  );
}

function Probe() {
  const isRunning = useAuiState((s) => s.thread.isRunning);
  const extras = useOptionalV2RuntimeExtras();
  return (
    <div>
      <span data-testid="running">{String(isRunning)}</span>
      <span data-testid="execution">{extras?.state.execution.type ?? "none"}</span>
      <button type="button" data-testid="send" disabled={isRunning}>
        Send
      </button>
      {extras?.projection.composerStopAvailable ? (
        <button type="button" data-testid="stop" onClick={() => void extras.stopComposer()}>
          Stop
        </button>
      ) : null}
      {extras?.permissions.map((permission) => (
        <div key={permission.id} data-testid="permission-card">
          {permission.id}
        </div>
      ))}
      <OpenCodePrimaryStatus />
    </div>
  );
}

interface Mounted {
  readonly container: HTMLElement;
  unmount(): void;
}

const mounted: Mounted[] = [];

function mount(controller: V2ThreadController): Mounted {
  const container = document.createElement("div");
  document.body.append(container);
  const root: Root = createRoot(container);
  act(() => root.render(<Scene controller={controller} />));
  const entry: Mounted = {
    container,
    unmount() {
      act(() => root.unmount());
      container.remove();
    },
  };
  mounted.push(entry);
  return entry;
}

afterEach(() => {
  for (const entry of mounted.splice(0)) entry.unmount();
});

function testId(scene: Mounted, id: string): HTMLElement {
  const element = scene.container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  if (!element) throw new Error(`missing [data-testid="${id}"]`);
  return element;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls a condition, flushing React updates inside `act` between checks. */
async function waitFor(predicate: () => boolean, budgetMs = 10000): Promise<void> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await act(async () => {
      await sleep(10);
    });
  }
  expect(predicate()).toBe(true);
}

interface Harness {
  readonly controller: V2ThreadController;
  readonly generation: FakeGeneration;
  readonly activityCalls: () => number;
}

function createHarness(
  fetchActivity: (call: number) => Promise<V2ActivityState>,
  generationOptions: GenerationOptions = {},
  config: Partial<V2ThreadControllerConfig> = {},
): Harness {
  const generation = createGeneration(1, generationOptions);
  let activityCallCount = 0;
  const controller = createV2ThreadController(
    createClient([generation]),
    {
      reconcileSilenceDelaysMs: [25, 50, 100],
      postCancelProbeDelayMs: 10,
      ...config,
    },
    {
      conversationId: CONVERSATION_ID,
      fetchActivity: async () => {
        activityCallCount += 1;
        return fetchActivity(activityCallCount);
      },
    },
  );
  return { controller, generation, activityCalls: () => activityCallCount };
}

/** Starts a running turn with one streaming assistant message. */
async function startRunningTurn(harness: Harness): Promise<Mounted> {
  await harness.controller.awaitReady();
  const scene = mount(harness.controller);
  act(() => {
    harness.generation.events.emit(executionStarted(10));
    harness.generation.events.emit(textStarted(11));
    harness.generation.events.emit(textDelta());
    harness.generation.events.emit(reasoningStarted(12));
    harness.generation.events.emit(reasoningDelta());
  });
  await waitFor(() => testId(scene, "running").textContent === "true");
  return scene;
}

describe("stale-running recovery reaches the runtime", () => {
  it("clears the spinner and restores Send when an idle probe settles the turn", async () => {
    // The turn's `running` state is TRANSIENT: the silence probes answer on a
    // 25/50/100 ms schedule, so a fixed answer sequence can settle the turn
    // between two 10 ms poll ticks under load - the assertion then waits for a
    // state that already came and went (observed as a 10.4 s parallel-only
    // timeout). The probe answer is therefore gated: it stays `running` until
    // this test has observed the running state, then the idle answer is
    // released. The behavior asserted is unchanged; only the race is removed.
    let probeAnswer: V2ActivityState = "running";
    const harness = createHarness(async () => probeAnswer);
    try {
      const scene = await startRunningTurn(harness);
      expect((testId(scene, "send") as HTMLButtonElement).disabled).toBe(true);
      expect(scene.container.querySelector("[data-primary-status]")).not.toBeNull();

      probeAnswer = "not-running";
      await waitFor(() => testId(scene, "running").textContent === "false");

      expect((testId(scene, "send") as HTMLButtonElement).disabled).toBe(false);
      expect(testId(scene, "execution").textContent).toBe("idle");
      expect(scene.container.querySelector("[data-primary-status]")).toBeNull();
    } finally {
      harness.controller.dispose();
    }
  }, 30000);

  it("keeps Stop, the permission card and the active turn while a prompt is pending", async () => {
    const harness = createHarness(async (call) => (call === 1 ? "running" : "not-running"), {
      permissionList: async () => [PERMISSION],
    });
    try {
      const scene = await startRunningTurn(harness);
      await waitFor(
        () => scene.container.querySelector('[data-testid="permission-card"]') !== null,
      );

      expect(scene.container.querySelector('[data-testid="stop"]')).not.toBeNull();
      expect(scene.container.textContent).toContain("Waiting for approval");

      // The idle probe must not settle over the pending prompt.
      await act(async () => {
        await sleep(200);
      });
      expect(scene.container.querySelector('[data-testid="permission-card"]')).not.toBeNull();
      expect(scene.container.querySelector('[data-testid="stop"]')).not.toBeNull();
      expect(testId(scene, "running").textContent).toBe("true");
      expect(testId(scene, "execution").textContent).not.toBe("idle");
    } finally {
      harness.controller.dispose();
    }
  }, 30000);

  it("keeps the spinner when the probe answers unknown", async () => {
    const harness = createHarness(async (call) => (call === 1 ? "running" : "unknown"));
    try {
      const scene = await startRunningTurn(harness);
      await act(async () => {
        await sleep(200);
      });
      expect(testId(scene, "running").textContent).toBe("true");
      expect(scene.container.querySelector("[data-primary-status]")).not.toBeNull();
    } finally {
      harness.controller.dispose();
    }
  }, 30000);

  it("keeps the spinner when the settle's history read fails", async () => {
    let historyReads = 0;
    const harness = createHarness(async (call) => (call === 1 ? "running" : "not-running"), {
      historyList: async () => {
        historyReads += 1;
        if (historyReads > 1) throw new Error("history read failed");
        return EMPTY_HISTORY;
      },
    });
    try {
      const scene = await startRunningTurn(harness);
      await act(async () => {
        await sleep(200);
      });
      expect(testId(scene, "running").textContent).toBe("true");
      expect(testId(scene, "execution").textContent).not.toBe("idle");
    } finally {
      harness.controller.dispose();
    }
  }, 30000);

  it("does not settle from a probe result that a new execution event superseded", async () => {
    const pending = deferred<V2ActivityState>();
    const harness = createHarness(async (call) => {
      if (call === 1) return "running";
      if (call === 2) return pending.promise;
      return "running";
    });
    try {
      const scene = await startRunningTurn(harness);
      await waitFor(() => harness.activityCalls() >= 2);
      act(() => {
        harness.generation.events.emit(statusBusy(13));
      });
      await act(async () => {
        pending.resolve("not-running");
        await sleep(0);
      });
      await act(async () => {
        await sleep(150);
      });
      expect(testId(scene, "running").textContent).toBe("true");
      expect(testId(scene, "execution").textContent).not.toBe("idle");
    } finally {
      harness.controller.dispose();
    }
  }, 30000);

  it("settles the cancelled turn as interrupted, never as a fake success", async () => {
    const harness = createHarness(
      async (call) => (call === 1 ? "running" : "not-running"),
      {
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
      },
      // The settle under test is the POST-CANCEL probe. A short silence delay
      // would let the silence probe settle the turn before the test can even
      // observe it running - the outcome would depend on scheduling, not on
      // cancellation.
      { reconcileSilenceDelaysMs: [5000] },
    );
    try {
      const scene = await startRunningTurn(harness);
      act(() => {
        testId(scene, "stop").click();
      });

      await waitFor(() => testId(scene, "execution").textContent === "error");
      expect(testId(scene, "running").textContent).toBe("false");
      expect((testId(scene, "send") as HTMLButtonElement).disabled).toBe(false);
    } finally {
      harness.controller.dispose();
    }
  }, 30000);

  it("probes on wake only when the turn has been silent past the first threshold", async () => {
    const callTimes: number[] = [];
    const harness = createHarness(
      async () => {
        callTimes.push(Date.now());
        return "running";
      },
      {},
      { reconcileSilenceDelaysMs: [200, 5000] },
    );
    try {
      await harness.controller.awaitReady();
      mount(harness.controller);
      harness.generation.events.emit(executionStarted(10));
      // Hydration probe + first silence probe.
      await waitFor(() => callTimes.length >= 2);
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() => callTimes.length >= 3);
      // A second focus inside the same silence window is not another probe.
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await act(async () => {
        await sleep(100);
      });
      expect(callTimes.length).toBe(3);
    } finally {
      harness.controller.dispose();
    }
  }, 30000);

  const wakeEvents: ReadonlyArray<{ name: string; fire: () => void }> = [
    {
      name: "visibilitychange while visible",
      fire: () => {
        document.dispatchEvent(new Event("visibilitychange"));
      },
    },
    {
      name: "focus",
      fire: () => {
        window.dispatchEvent(new Event("focus"));
      },
    },
    {
      name: "a persisted pageshow",
      fire: () => {
        const event = new Event("pageshow");
        Object.defineProperty(event, "persisted", { value: true });
        window.dispatchEvent(event);
      },
    },
    {
      name: "online",
      fire: () => {
        window.dispatchEvent(new Event("online"));
      },
    },
  ];

  for (const wake of wakeEvents) {
    it(`probes once per silence window on ${wake.name}`, async () => {
      const callTimes: number[] = [];
      const harness = createHarness(
        async () => {
          callTimes.push(Date.now());
          return "running";
        },
        {},
        { reconcileSilenceDelaysMs: [200, 5000] },
      );
      try {
        await harness.controller.awaitReady();
        mount(harness.controller);
        act(() => {
          harness.generation.events.emit(executionStarted(10));
        });
        await waitFor(() => callTimes.length >= 2);
        // The wake trigger requires the turn to be silent past the first
        // threshold; the timer just fired at 200ms, so this is old enough.
        act(() => wake.fire());
        await waitFor(() => callTimes.length >= 3);
        act(() => wake.fire());
        await act(async () => {
          await sleep(100);
        });
        expect(callTimes.length).toBe(3);
      } finally {
        harness.controller.dispose();
      }
    }, 30000);
  }

  it("keeps Stop available and the turn active while a prompt waits, even with no bound execution", async () => {
    const harness = createHarness(async () => "not-running", {
      permissionList: async () => [PERMISSION],
    });
    try {
      await harness.controller.awaitReady();
      const scene = mount(harness.controller);
      await waitFor(
        () => scene.container.querySelector('[data-testid="permission-card"]') !== null,
      );
      // waitingForUser is what keeps the stop affordance: there is no
      // execution binding at all in this case.
      expect(scene.container.querySelector('[data-testid="stop"]')).not.toBeNull();
      expect(scene.container.textContent).toContain("Waiting for approval");
      expect((testId(scene, "send") as HTMLButtonElement).disabled).toBe(true);
    } finally {
      harness.controller.dispose();
    }
  }, 30000);
});
