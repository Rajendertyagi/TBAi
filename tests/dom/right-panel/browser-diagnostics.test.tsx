/**
 * Browser diagnostics recovery card (P3c) in the real BrowserSurface.
 *
 * One render per install state, all from the allowlisted DTO only: a hostile
 * body's extra fields (doctor fix text, host paths, exit codes) never reach the
 * DOM. "Check again" re-reads with a visible loading state and shows a failed
 * re-check instead of silently keeping the old card; "Retry" reconnects the
 * relay; and a relay that reports streaming again clears the card without a
 * reload.
 *
 * The relay transport seams are stubbed at the DOM boundary (fake WebSocket,
 * fetch) while the component, hooks and stores are real.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { BrowserTabRecord } from "@web/features/right-panel/state/rightPanelStore";

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closed = { code, reason };
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  receive(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

const { BrowserSurface } = await import("@web/features/right-panel/components/BrowserSurface.tsx");
const { useRightPanelStore } = await import("@web/features/right-panel/state/rightPanelStore.ts");

const projectA = { kind: "project", folderId: "folder-a" } as const;

const liveTab: BrowserTabRecord = {
  id: "workbench:tab-1",
  kind: "browser",
  url: "https://a.example/",
  agentBrowserTabRef: "target-1",
  owner: "user",
};

let container: HTMLElement;
let root: Root | null = null;

function mount(): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(<BrowserSurface tab={liveTab} scopeRef={projectA} />);
  });
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function query<T extends HTMLElement>(testId: string): T | null {
  return container.querySelector<T>(`[data-testid="${testId}"]`);
}

function surface(): HTMLElement {
  return query<HTMLElement>("right-panel-browser")!;
}

function installState(): string | null {
  return query<HTMLElement>("browser-diagnostics")?.getAttribute("data-install-state") ?? null;
}

// -- environment stubs -------------------------------------------------------

const originalWebSocket = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
const originalFetch = globalThis.fetch;

let fetchCalls: string[] = [];

function stubFetch(handler: (url: string) => Response | Promise<Response>): void {
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    fetchCalls.push(url);
    return Promise.resolve(handler(url));
  }) as typeof fetch;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

/** The allowlisted DTO plus fields the server never sends (and the UI must not echo). */
function diagnosticBody(state: string, overrides: Record<string, unknown> = {}) {
  return {
    state,
    message: `message for ${state}`,
    installHint: null,
    version: null,
    failedChecks: [],
    failedCheckCategories: {},
    // Outside the allowlist: doctor fix text, host paths, process detail.
    checks: [
      {
        id: "chrome.installed",
        category: "browser",
        status: "fail",
        message: "chrome at C:\\Users\\dev\\chrome.exe",
        fix: "agent-browser doctor --fix",
      },
    ],
    exitCode: 127,
    command: "agent-browser doctor --fix",
    hostPath: "C:\\Program Files\\agent-browser\\agent-browser.exe",
    ...overrides,
  };
}

beforeEach(() => {
  FakeWebSocket.instances = [];
  fetchCalls = [];
  Object.defineProperty(globalThis, "WebSocket", {
    value: FakeWebSocket,
    configurable: true,
    writable: true,
  });
  stubFetch(() => jsonResponse({}));
  useRightPanelStore.setState({
    scopes: {
      "project:folder-a": { tabs: [liveTab], activeTabId: liveTab.id },
    },
    pinnedScopeRef: null,
    artifactView: "visual",
  });
});

afterEach(() => {
  if (root) act(() => root.unmount());
  root = null;
  container?.remove();
  if (originalWebSocket) Object.defineProperty(globalThis, "WebSocket", originalWebSocket);
  globalThis.fetch = originalFetch;
});

/** Open the relay socket of the mounted surface. */
function openRelay(): FakeWebSocket {
  const socket = FakeWebSocket.instances.at(-1)!;
  act(() => socket.open());
  return socket;
}

/** Drive the relay into the unavailable phase the diagnostics card serves. */
async function driveUnavailable(): Promise<FakeWebSocket> {
  const socket = openRelay();
  act(() => socket.receive({ type: "relay_status", state: "stream_unavailable" }));
  await settle();
  return socket;
}

/** No hostile extra field may be echoed anywhere in the card's markup. */
function expectNoHostileEcho(card: HTMLElement): void {
  const html = card.outerHTML;
  for (const marker of ["C:\\", "--fix", "exitCode", "127", "hostPath"]) {
    expect(html).not.toContain(marker);
  }
}

// -- one render per diagnostic state -----------------------------------------

describe("diagnostic states", () => {
  it("renders cli_missing with install guidance", async () => {
    stubFetch(() =>
      jsonResponse(
        diagnosticBody("cli_missing", {
          message: "Agent Browser CLI is missing",
          installHint: "npm i -g agent-browser && agent-browser install",
        }),
      ),
    );
    mount();
    await settle();
    await driveUnavailable();

    const card = query<HTMLElement>("browser-diagnostics")!;
    expect(card.getAttribute("data-install-state")).toBe("cli_missing");
    expect(card.textContent).toContain("Agent Browser is not installed");
    expect(query("browser-diagnostics-message")?.textContent).toBe("Agent Browser CLI is missing");
    expect(query("browser-diagnostics-guidance")?.textContent).toContain(
      "Install the Agent Browser CLI",
    );
    expect(query("browser-diagnostics-hint")?.textContent).toBe(
      "npm i -g agent-browser && agent-browser install",
    );
    expect(query("browser-diagnostics-version")).toBeNull();
    expectNoHostileEcho(card);
  });

  it("renders chrome_missing with its own guidance", async () => {
    stubFetch(() =>
      jsonResponse(
        diagnosticBody("chrome_missing", {
          message: "Chrome is missing",
          installHint: "agent-browser install",
          failedChecks: ["chrome.installed"],
          failedCheckCategories: { "chrome.installed": "browser" },
        }),
      ),
    );
    mount();
    await settle();
    await driveUnavailable();

    const card = query<HTMLElement>("browser-diagnostics")!;
    expect(card.getAttribute("data-install-state")).toBe("chrome_missing");
    expect(card.textContent).toContain("Chrome is missing");
    expect(query("browser-diagnostics-guidance")?.textContent).toContain("Chrome browser");
    expect(query("browser-diagnostics-failed-check")?.textContent).toContain("chrome.installed");
    expect(query("browser-diagnostics-failed-check")?.textContent).toContain("browser");
    expectNoHostileEcho(card);
  });

  it("renders doctor_failed with the failed checks and their categories", async () => {
    stubFetch(() =>
      jsonResponse(
        diagnosticBody("doctor_failed", {
          message: "agent-browser doctor reported a problem",
          installHint: "agent-browser doctor",
          version: "0.45.1",
          failedChecks: ["env.version"],
          failedCheckCategories: { "env.version": "cli", "not.failed": "browser" },
        }),
      ),
    );
    mount();
    await settle();
    await driveUnavailable();

    const card = query<HTMLElement>("browser-diagnostics")!;
    expect(card.getAttribute("data-install-state")).toBe("doctor_failed");
    expect(card.textContent).toContain("Browser setup check failed");
    expect(query("browser-diagnostics-version")?.textContent).toContain("0.45.1");
    const failed = container.querySelectorAll('[data-testid="browser-diagnostics-failed-check"]');
    expect(failed).toHaveLength(1);
    expect(failed[0]!.textContent).toContain("env.version");
    expect(failed[0]!.textContent).toContain("cli");
    // A category for a check that did not fail is not rendered.
    expect(card.textContent).not.toContain("not.failed");
    expectNoHostileEcho(card);
  });

  it("renders ready as a stream problem, not an install problem", async () => {
    stubFetch(() =>
      jsonResponse(
        diagnosticBody("ready", {
          message: "agent-browser is ready",
          version: "0.45.1",
        }),
      ),
    );
    mount();
    await settle();
    await driveUnavailable();

    const card = query<HTMLElement>("browser-diagnostics")!;
    expect(card.getAttribute("data-install-state")).toBe("ready");
    expect(card.textContent).toContain("Browser stream unavailable");
    expect(query("browser-diagnostics-guidance")?.textContent).toContain(
      "installation looks healthy",
    );
    expect(query("browser-diagnostics-hint")).toBeNull();
    expectNoHostileEcho(card);
  });
});

// -- actions ----------------------------------------------------------------

describe("recovery actions", () => {
  it("Check again re-fetches with visible loading and keeps the last result on failure", async () => {
    let resolveSecond: ((response: Response) => void) | null = null;
    let call = 0;
    stubFetch(() => {
      call += 1;
      if (call === 1) return jsonResponse(diagnosticBody("cli_missing", { message: "first" }));
      if (call === 2) {
        return new Promise<Response>((resolve) => {
          resolveSecond = resolve;
        });
      }
      return new Response("{}", { status: 503 });
    });
    mount();
    await settle();
    await driveUnavailable();
    expect(installState()).toBe("cli_missing");
    expect(fetchCalls).toHaveLength(1);

    const refresh = query<HTMLButtonElement>("browser-diagnostics-refresh")!;
    act(() => refresh.click());
    await settle();

    expect(fetchCalls).toHaveLength(2);
    expect(refresh.disabled).toBe(true);
    expect(refresh.textContent).toBe("Checking…");
    expect(query("browser-diagnostics-loading")).not.toBeNull();

    act(() =>
      resolveSecond!(jsonResponse(diagnosticBody("chrome_missing", { message: "second" }))),
    );
    await settle();

    expect(installState()).toBe("chrome_missing");
    expect(query("browser-diagnostics-message")?.textContent).toBe("second");
    expect(refresh.disabled).toBe(false);

    // A failed re-check is reported, and the last good diagnostic stays.
    act(() => refresh.click());
    await settle();
    expect(fetchCalls).toHaveLength(3);
    expect(query("browser-diagnostics-error")).not.toBeNull();
    expect(installState()).toBe("chrome_missing");
  });

  it("Retry reconnects the relay", async () => {
    stubFetch(() => jsonResponse(diagnosticBody("cli_missing")));
    mount();
    await settle();
    const socket = await driveUnavailable();
    expect(FakeWebSocket.instances).toHaveLength(1);

    // The relay's own socket is gone (the reconnect budget is running).
    act(() => socket.onclose?.({ code: 1006 }));
    expect(surface().getAttribute("data-relay-phase")).toBe("reconnecting");

    act(() => query<HTMLButtonElement>("browser-relay-retry")!.click());
    await settle();

    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it("transitions from diagnostics back to live streaming without a reload", async () => {
    stubFetch(() => jsonResponse(diagnosticBody("ready", { message: "agent-browser is ready" })));
    mount();
    await settle();
    const socket = await driveUnavailable();
    expect(query("browser-diagnostics")).not.toBeNull();

    act(() => socket.receive({ type: "relay_status", state: "streaming" }));

    expect(query("browser-diagnostics")).toBeNull();
    expect(surface().getAttribute("data-relay-phase")).toBe("streaming");
    expect(query("browser-relay-status")?.textContent).toContain("Live");
    // Same connection: recovery is the relay reconnect path, not a remount.
    expect(FakeWebSocket.instances).toHaveLength(1);
  });
});
