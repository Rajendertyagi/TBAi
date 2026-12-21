/**
 * SchedulerPage owns a 5 s running-state poll for the life of the page.
 *
 * Its cleanup must cancel the INTERVAL with `clearInterval`. In this runtime's
 * timer implementation `clearTimeout` happens to share the handle space, so a
 * fetch-count assertion alone cannot see the defect - but the API pairing is
 * the invariant that holds across environments (Node keeps separate timer
 * lists, and there `clearTimeout(intervalHandle)` clears nothing). The guard
 * wraps the timer globals and asserts which clear function receives the
 * interval handle; a companion test checks the poll actually stops after
 * unmount in this environment.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";

const { SchedulerPage } = await import("@web/features/scheduler/SchedulerPage.tsx");

/** The page's poll window (SchedulerPage's 5 s interval). */
const RUNNING_POLL_MS = 5000;

let summaryCalls = 0;
let realFetch: typeof fetch;

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

/** Every endpoint the page touches on mount, with a shape its stores accept. */
function responseFor(url: string): Response {
  if (url.includes("/api/scheduler/summary")) {
    summaryCalls += 1;
    return jsonResponse({ running: [], problemRuns: [] });
  }
  if (url.includes("/api/scheduler/jobs")) return jsonResponse([]);
  if (url.includes("/api/providers")) return jsonResponse([]);
  if (url.includes("/api/conversations")) return jsonResponse({ threads: [] });
  return jsonResponse({});
}

let container: HTMLElement;
let root: Root | null = null;

function mount(): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(
      <MemoryRouter initialEntries={["/scheduler"]}>
        <SchedulerPage />
      </MemoryRouter>,
    );
  });
}

function unmount(): void {
  act(() => root?.unmount());
  root = null;
}

/** Drain the fetch continuations and the state updates they cause. */
async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
}

beforeEach(() => {
  summaryCalls = 0;
  realFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return Promise.resolve(responseFor(url));
  }) as typeof fetch;
});

afterEach(() => {
  unmount();
  container?.remove();
  globalThis.fetch = realFetch;
});

describe("SchedulerPage running-state poll", () => {
  it("releases the interval handle with clearInterval, never clearTimeout", async () => {
    const realSetInterval = globalThis.setInterval;
    const realClearInterval = globalThis.clearInterval;
    const realClearTimeout = globalThis.clearTimeout;
    let intervalHandle: unknown;
    const cleared: Array<{ by: "interval" | "timeout"; handle: unknown }> = [];
    globalThis.setInterval = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      const handle = realSetInterval(fn, ms, ...args);
      if (ms === RUNNING_POLL_MS) intervalHandle = handle;
      return handle;
    }) as typeof setInterval;
    globalThis.clearInterval = ((handle?: Parameters<typeof realClearInterval>[0]) => {
      cleared.push({ by: "interval", handle });
      realClearInterval(handle);
    }) as typeof clearInterval;
    globalThis.clearTimeout = ((handle?: Parameters<typeof realClearTimeout>[0]) => {
      cleared.push({ by: "timeout", handle });
      realClearTimeout(handle);
    }) as typeof clearTimeout;
    try {
      mount();
      await flush();
      expect(intervalHandle).toBeDefined();

      unmount();

      expect(cleared).toContainEqual({ by: "interval", handle: intervalHandle });
      expect(cleared).not.toContainEqual({ by: "timeout", handle: intervalHandle });
    } finally {
      if (intervalHandle !== undefined) {
        realClearInterval(intervalHandle as Parameters<typeof realClearInterval>[0]);
      }
      globalThis.setInterval = realSetInterval;
      globalThis.clearInterval = realClearInterval;
      globalThis.clearTimeout = realClearTimeout;
    }
  });

  it("stops fetching after unmount", async () => {
    jest.useFakeTimers();
    try {
      mount();
      await flush();
      const afterMount = summaryCalls;
      expect(afterMount).toBeGreaterThanOrEqual(1);

      unmount();
      await flush();

      // Well past three poll windows: a live interval would fetch again.
      await act(async () => {
        jest.advanceTimersByTime(RUNNING_POLL_MS * 3);
      });
      await flush();

      expect(summaryCalls).toBe(afterMount);
    } finally {
      jest.useRealTimers();
    }
  });
});
