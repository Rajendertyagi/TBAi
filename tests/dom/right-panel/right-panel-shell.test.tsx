/**
 * Right workbench shell (P1): render/hide, the Ctrl+Shift+B toggle, tab
 * switching, the project scope pill, resize wiring and the "no second thread
 * surface" boundary.
 *
 * The panel is mounted on its own, inside a MemoryRouter, with the conversation
 * probe mocked - the shell only needs the ACTIVE conversation's row, never a
 * real backend. Chat tabs and the route are set up before hiding the panel and
 * asserted unchanged afterwards: hiding is UI-only.
 */
import { afterEach, beforeEach, describe, expect, it, jest, mock } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { repoPath } from "../../helpers/repo-root";

type ProbeResult =
  | { status: "exists"; data: Record<string, unknown> }
  | { status: "gone"; data: null }
  | { status: "unknown"; data: null };

let nextProbe: ProbeResult = { status: "unknown", data: null };
/** Per-id answers; ids absent here fall back to `nextProbe`. */
let probeResults: Record<string, ProbeResult> = {};
/** Conversation ids passed to probeConversation, in order (retry-bound evidence). */
let probeCalls: string[] = [];
/** When set, the next probe hangs until the test resolves it (pending-state coverage). */
let deferredProbe: {
  promise: Promise<ProbeResult>;
  resolve: (result: ProbeResult) => void;
} | null = null;

function deferProbe(): { resolve: (result: ProbeResult) => void } {
  let resolve!: (result: ProbeResult) => void;
  const promise = new Promise<ProbeResult>((res) => {
    resolve = res;
  });
  deferredProbe = { promise, resolve };
  return { resolve };
}

mock.module("@web/features/chat/state/conversationExistence", () => ({
  probeConversation: (id: string) => {
    probeCalls.push(id);
    return deferredProbe ? deferredProbe.promise : Promise.resolve(probeResults[id] ?? nextProbe);
  },
  classifyExistence: (status: number) =>
    status === 404 ? "gone" : status >= 200 && status < 300 ? "exists" : "unknown",
  reconcileConversations: async (ids: string[]) => new Map(ids.map((id) => [id, "unknown"])),
  ConversationNotFoundError: class ConversationNotFoundError extends Error {},
}));

const { MemoryRouter, useLocation } = await import("react-router");
const { RightPanel } = await import("@web/features/right-panel/RightPanel.tsx");
const { useRightPanelShortcut } = await import(
  "@web/features/right-panel/state/useRightPanelShortcut.ts"
);
const { useDesktopLayout } = await import("@web/features/desktop/state/desktopLayout.ts");
const { useRightPanelStore } = await import("@web/features/right-panel/state/rightPanelStore.ts");
const { openWorkbenchContent } = await import(
  "@web/features/right-panel/state/workbenchContent.ts"
);
const { useChatTabsStore } = await import("@web/features/chat/state/chatTabs.ts");
const { useFoldersStore } = await import("@web/features/folders/state/foldersStore.ts");
const { PROBE_RETRY_DELAYS_MS } = await import(
  "@web/features/right-panel/state/useActiveWorkbenchScope.ts"
);
const { RIGHT_PANEL_DEFAULT_WIDTH, RIGHT_PANEL_MIN_WIDTH, RIGHT_PANEL_RESIZE_STEP } = await import(
  "@web/lib/window-chrome.ts"
);

/** Mirrors AppShell's composition: the shortcut lives in the shell, the panel beside it. */
function ShellProbe() {
  useRightPanelShortcut();
  const location = useLocation();
  return (
    <>
      <div data-testid="path" data-path={location.pathname} />
      <RightPanel />
    </>
  );
}

let container: HTMLElement;
let root: Root;

function mount(): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(
      <MemoryRouter initialEntries={["/chat/conv-1"]}>
        <ShellProbe />
      </MemoryRouter>,
    );
  });
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Let queued microtasks (probe continuations) run under fake timers. */
async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  });
}

function panel(): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-testid="right-panel"]');
}

function routePath(): string | null {
  return (
    container.querySelector<HTMLElement>('[data-testid="path"]')?.getAttribute("data-path") ?? null
  );
}

function scopePill(): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-testid="right-panel-scope"]');
}

function pressShortcut(): void {
  act(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "b", ctrlKey: true, shiftKey: true, bubbles: true }),
    );
  });
}

const realFetch = globalThis.fetch;
let folderStatuses: Record<string, number> = {};

/** Folder registry probe: the pruning authority is GET /api/folders/:id. */
function installFolderProbeStub(): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    for (const [id, status] of Object.entries(folderStatuses)) {
      if (url.includes(`/api/folders/${id}`)) {
        return new Response(status === 404 ? "missing" : "ok", { status });
      }
    }
    // The folder LIST endpoint must parse as JSON (the store assigns it).
    if (/\/api\/folders(\?|$)/.test(url)) {
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
}

beforeEach(() => {
  folderStatuses = {};
  installFolderProbeStub();
  nextProbe = { status: "unknown", data: null };
  probeResults = {};
  probeCalls = [];
  deferredProbe = null;
  useDesktopLayout.setState({
    sidebarVisible: true,
    rightPanelVisible: true,
    rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
  });
  useRightPanelStore.setState({ scopes: {}, pinnedScopeRef: null });
  useChatTabsStore.setState({
    localActiveKey: undefined,
    hasLocalDraft: false,
    detachedRefs: {},
    membershipFailures: {},
    suppressedDelayedAdds: {},
  });
  useFoldersStore.setState({ folders: [], foldersLoaded: true });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  if (root) act(() => root.unmount());
  container?.remove();
});

describe("the workbench renders and hides", () => {
  it("renders the workbench with an empty unified tab strip by default", () => {
    mount();
    const aside = panel();
    expect(aside).not.toBeNull();
    expect(aside!.getAttribute("aria-label")).toBe("Workbench");
    expect(container.querySelector('[data-testid="right-panel-empty"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="right-panel-browser"]')).toBeNull();
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(0);
    // One tab strip owner: the workbench's own, never a second chat strip.
    expect(container.querySelectorAll('[role="tablist"]')).toHaveLength(1);
  });

  it("opens a Browser tab from the empty state and persists it under the chat scope", async () => {
    nextProbe = { status: "exists", data: { workspaceMode: "simple", workspaceFolderId: null } };
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    mount();
    await settle();

    const open = container.querySelector<HTMLButtonElement>(
      '[data-testid="right-panel-empty"] button',
    )!;
    expect(open.disabled).toBe(false);
    act(() => open.dispatchEvent(new MouseEvent("click", { bubbles: true })));

    expect(container.querySelector('[data-testid="right-panel-browser"]')).not.toBeNull();
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(1);
    // Device-local persistence of the per-scope model, under its own key.
    const persisted = JSON.parse(localStorage.getItem("tbai:rightPanelStore") ?? "{}") as {
      state?: { scopes?: Record<string, unknown> };
    };
    expect(Object.keys(persisted.state?.scopes ?? {})).toEqual(["conversation:conv-1"]);
    // The retired scaffold field is not persisted by desktopLayout anymore.
    const desktop = JSON.parse(localStorage.getItem("tbai:desktopLayout") ?? "{}") as {
      state?: Record<string, unknown>;
    };
    expect(desktop.state).not.toBeUndefined();
    expect(desktop.state?.rightPanelTab).toBeUndefined();
  });

  it("moves between tabs with the arrow keys", async () => {
    nextProbe = { status: "exists", data: { workspaceMode: "simple", workspaceFolderId: null } };
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    const scope = { kind: "conversation", conversationId: "conv-1" } as const;
    openWorkbenchContent(scope, { kind: "browser", url: "https://a.example/" });
    openWorkbenchContent(scope, { kind: "browser", url: "https://b.example/" });
    mount();
    await settle();

    const tablist = container.querySelector<HTMLElement>('[role="tablist"]')!;
    act(() =>
      tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })),
    );
    const bucket = useRightPanelStore.getState().scopes["conversation:conv-1"];
    const active = bucket?.tabs.find((tab) => tab.id === bucket.activeTabId);
    expect(active?.kind === "browser" ? active.url : null).toBe("https://a.example/");
  });
});

describe("Ctrl+Shift+B toggles visibility without touching chat state", () => {
  it("hides and restores the panel", () => {
    mount();
    expect(panel()).not.toBeNull();

    pressShortcut();
    expect(panel()).toBeNull();
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(false);

    pressShortcut();
    expect(panel()).not.toBeNull();
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(true);
  });

  it("leaves chatTabs and the route untouched while hidden", () => {
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    mount();
    const before = useChatTabsStore.getState();

    pressShortcut();
    expect(panel()).toBeNull();

    const after = useChatTabsStore.getState();
    expect(after.localActiveKey).toBe(before.localActiveKey);
    expect(after.hasLocalDraft).toBe(before.hasLocalDraft);
    expect(after.detachedRefs).toBe(before.detachedRefs);
    expect(routePath()).toBe("/chat/conv-1");
  });

  it("ignores the chord when Alt is pressed", () => {
    mount();
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "b",
          ctrlKey: true,
          shiftKey: true,
          altKey: true,
          bubbles: true,
        }),
      );
    });
    expect(panel()).not.toBeNull();
  });
});

describe("the collapse button hides the panel only", () => {
  it("unmounts the content and keeps chatTabs and the route", () => {
    useChatTabsStore.setState({ localActiveKey: "agent:conv-9" });
    mount();
    const collapse = container.querySelector<HTMLElement>(
      'button[aria-label="Collapse workbench"]',
    )!;
    act(() => collapse.dispatchEvent(new MouseEvent("click", { bubbles: true })));

    expect(panel()).toBeNull();
    expect(useChatTabsStore.getState().localActiveKey).toBe("agent:conv-9");
    expect(routePath()).toBe("/chat/conv-1");
  });
});

describe("the scope pill reads the active conversation's project", () => {
  it("shows the registered folder's name and colour", async () => {
    useFoldersStore.setState({
      foldersLoaded: true,
      folders: [
        {
          id: "folder-1",
          name: "Project A",
          alias: null,
          path: "D:/Temp/project-a",
          color: "#ef4444",
          isOpen: true,
          sortOrder: 0,
          kind: "regular",
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });
    nextProbe = {
      status: "exists",
      data: { workspaceMode: "project", workspaceFolderId: "folder-1" },
    };
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    mount();
    await settle();

    expect(scopePill()?.textContent).toBe("Project A");
    const dot = scopePill()!.querySelector<HTMLElement>("[data-scope-dot]")!;
    expect(dot.style.backgroundColor).toBe("#ef4444");
  });

  it("uses the folder alias when one is set", async () => {
    useFoldersStore.setState({
      foldersLoaded: true,
      folders: [
        {
          id: "folder-1",
          name: "project-a",
          alias: "Payments",
          path: "D:/Temp/project-a",
          color: "#22c55e",
          isOpen: true,
          sortOrder: 0,
          kind: "regular",
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });
    nextProbe = {
      status: "exists",
      data: { workspaceMode: "project", workspaceFolderId: "folder-1" },
    };
    useChatTabsStore.setState({ localActiveKey: "agent:conv-2" });
    mount();
    await settle();

    expect(scopePill()?.textContent).toBe("Payments");
  });

  it("reads Chat for a simple chat - never Global", async () => {
    nextProbe = { status: "exists", data: { workspaceMode: "simple", workspaceFolderId: null } };
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    mount();
    await settle();

    expect(scopePill()?.textContent).toBe("Chat");
  });

  it("never reads Global while the probe for the active conversation is pending", async () => {
    useFoldersStore.setState({
      foldersLoaded: true,
      folders: [
        {
          id: "folder-1",
          name: "Project A",
          alias: null,
          path: "D:/Temp/project-a",
          color: "#ef4444",
          isOpen: true,
          sortOrder: 0,
          kind: "regular",
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });
    const deferred = deferProbe();
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    mount();
    await settle();

    // The probe has not answered: the pill is neutral, not "Global".
    expect(scopePill()?.getAttribute("data-scope-pending")).toBe("true");
    expect(scopePill()?.textContent).not.toBe("Global");

    await act(async () => {
      deferred.resolve({
        status: "exists",
        data: { workspaceMode: "project", workspaceFolderId: "folder-1" },
      });
      await Promise.resolve();
    });
    await settle();

    expect(scopePill()?.getAttribute("data-scope-pending")).toBeNull();
    expect(scopePill()?.textContent).toBe("Project A");
  });

  it("reads the neutral no-chat label with no active conversation or a draft", async () => {
    mount();
    await settle();
    expect(scopePill()?.textContent).toBe("No chat");

    act(() => useChatTabsStore.setState({ hasLocalDraft: true, localActiveKey: "chat:new" }));
    await settle();
    expect(scopePill()?.textContent).toBe("No chat");
  });
});

describe("stored and pinned conversation scopes are pruned only on a confirmed 404", () => {
  const storedScope = { kind: "conversation", conversationId: "conv-9" } as const;

  it("prunes a stored conversation bucket that is not the active tab", async () => {
    probeResults = {
      "conv-1": { status: "exists", data: { workspaceMode: "simple", workspaceFolderId: null } },
      "conv-9": { status: "gone", data: null },
    };
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    openWorkbenchContent(storedScope, { kind: "browser", url: "https://nine.example/" });

    mount();
    await settle();

    expect(useRightPanelStore.getState().scopes["conversation:conv-9"]).toBeUndefined();
  });

  it("clears a pin whose conversation is confirmed gone, even with no bucket", async () => {
    probeResults = { "conv-9": { status: "gone", data: null } };
    useRightPanelStore.getState().pinScope(storedScope);

    mount();
    await settle();

    expect(useRightPanelStore.getState().pinnedScopeRef).toBeNull();
  });

  it("keeps a stored scope while its conversation exists", async () => {
    probeResults = {
      "conv-9": { status: "exists", data: { workspaceMode: "simple", workspaceFolderId: null } },
    };
    openWorkbenchContent(storedScope, { kind: "browser", url: "https://nine.example/" });

    mount();
    await settle();

    expect(useRightPanelStore.getState().scopes["conversation:conv-9"]).toBeDefined();
  });

  it("retries an unknown sweep probe a bounded number of times and never prunes", async () => {
    jest.useFakeTimers();
    try {
      probeResults = { "conv-9": { status: "unknown", data: null } };
      openWorkbenchContent(storedScope, { kind: "browser", url: "https://nine.example/" });
      mount();
      await flush();
      expect(probeCalls.filter((id) => id === "conv-9")).toHaveLength(1);

      for (const delay of PROBE_RETRY_DELAYS_MS) {
        await act(async () => {
          jest.advanceTimersByTime(delay);
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
        });
        await flush();
      }

      expect(probeCalls.filter((id) => id === "conv-9")).toHaveLength(
        1 + PROBE_RETRY_DELAYS_MS.length,
      );
      expect(useRightPanelStore.getState().scopes["conversation:conv-9"]).toBeDefined();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("an undetermined probe is never treated as Global", () => {
  it("keeps the pill pending while an unknown probe is still retrying", async () => {
    nextProbe = { status: "unknown", data: null };
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    mount();
    await settle();

    expect(probeCalls).toEqual(["conv-1"]);
    expect(scopePill()?.getAttribute("data-scope-pending")).toBe("true");
    expect(scopePill()?.textContent).not.toBe("Global");
  });

  it("resolves the neutral label only for a confirmed gone conversation", async () => {
    nextProbe = { status: "gone", data: null };
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    mount();
    await settle();

    expect(scopePill()?.getAttribute("data-scope-pending")).toBeNull();
    expect(scopePill()?.textContent).toBe("No chat");
    // A confirmed answer ends the chain: no retry is scheduled.
    expect(probeCalls).toEqual(["conv-1"]);
  });

  it("retries an unknown probe a bounded number of times, then stays pending", async () => {
    jest.useFakeTimers();
    try {
      nextProbe = { status: "unknown", data: null };
      useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
      mount();
      await flush();
      expect(probeCalls).toHaveLength(1);

      for (const delay of PROBE_RETRY_DELAYS_MS) {
        await act(async () => {
          jest.advanceTimersByTime(delay);
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
        });
        await flush();
      }

      expect(probeCalls).toEqual(Array(1 + PROBE_RETRY_DELAYS_MS.length).fill("conv-1"));
      expect(scopePill()?.getAttribute("data-scope-pending")).toBe("true");
      expect(scopePill()?.textContent).not.toBe("Global");

      // No runaway: time passing after the budget is spent schedules nothing.
      await act(async () => {
        jest.advanceTimersByTime(60_000);
      });
      await flush();
      expect(probeCalls).toHaveLength(1 + PROBE_RETRY_DELAYS_MS.length);
    } finally {
      jest.useRealTimers();
    }
  });

  it("resolves the scope when a retry is confirmed", async () => {
    jest.useFakeTimers();
    try {
      nextProbe = { status: "unknown", data: null };
      useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
      mount();
      await flush();
      expect(probeCalls).toHaveLength(1);

      nextProbe = { status: "exists", data: { workspaceMode: "simple", workspaceFolderId: null } };
      await act(async () => {
        jest.advanceTimersByTime(PROBE_RETRY_DELAYS_MS[0]!);
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      await flush();

      expect(probeCalls).toHaveLength(2);
      expect(scopePill()?.getAttribute("data-scope-pending")).toBeNull();
      expect(scopePill()?.textContent).toBe("Chat");
    } finally {
      jest.useRealTimers();
    }
  });

  it("ignores a stale probe result after the active conversation changes", async () => {
    const deferred = deferProbe();
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    mount();
    await settle();
    expect(scopePill()?.getAttribute("data-scope-pending")).toBe("true");

    // The next probe answers directly; the first one is still deferred.
    deferredProbe = null;
    nextProbe = { status: "exists", data: { workspaceMode: "simple", workspaceFolderId: null } };
    act(() => useChatTabsStore.setState({ localActiveKey: "chat:conv-2" }));
    await settle();
    expect(scopePill()?.textContent).toBe("Chat");

    // The old conversation's probe finally answers with a project. It belongs
    // to a ref that is no longer active: it must not disturb this pill.
    await act(async () => {
      deferred.resolve({
        status: "exists",
        data: { workspaceMode: "project", workspaceFolderId: "folder-1" },
      });
      await Promise.resolve();
    });
    await settle();

    expect(scopePill()?.getAttribute("data-scope-pending")).toBeNull();
    expect(scopePill()?.textContent).toBe("Chat");
  });
});

describe("pin vs follow", () => {
  it("pins the displayed scope and returns to following the active chat", async () => {
    nextProbe = { status: "exists", data: { workspaceMode: "simple", workspaceFolderId: null } };
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    mount();
    await settle();

    const pin = container.querySelector<HTMLElement>('[data-testid="right-panel-pin"]')!;
    expect(pin.getAttribute("aria-pressed")).toBe("false");

    act(() => pin.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(useRightPanelStore.getState().pinnedScopeRef).toEqual({
      kind: "conversation",
      conversationId: "conv-1",
    });
    expect(
      container
        .querySelector('[data-testid="right-panel-scope-group"]')!
        .getAttribute("data-scope-pinned"),
    ).toBe("true");
    expect(pin.getAttribute("aria-pressed")).toBe("true");

    // Switching the active chat does not retarget the pin.
    act(() => useChatTabsStore.setState({ localActiveKey: "chat:conv-2" }));
    await settle();
    expect(useRightPanelStore.getState().pinnedScopeRef).toEqual({
      kind: "conversation",
      conversationId: "conv-1",
    });

    act(() => pin.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(useRightPanelStore.getState().pinnedScopeRef).toBeNull();
    expect(pin.getAttribute("aria-pressed")).toBe("false");
  });

  it("clears a stale project pin once the folder probe confirms deletion", async () => {
    folderStatuses = { "folder-gone": 404 };
    installFolderProbeStub();
    useRightPanelStore.setState({
      pinnedScopeRef: { kind: "project", folderId: "folder-gone" },
    });
    mount();
    await settle();

    expect(useRightPanelStore.getState().pinnedScopeRef).toBeNull();
  });

  it("keeps a project pin while the folder probe reports existing or unavailable", async () => {
    folderStatuses = { "folder-1": 200 };
    installFolderProbeStub();
    useRightPanelStore.setState({
      pinnedScopeRef: { kind: "project", folderId: "folder-1" },
    });
    // The OPEN list is irrelevant to pruning authority: unloaded or missing
    // from it does not mean deleted.
    useFoldersStore.setState({ foldersLoaded: false, folders: [] });
    mount();
    await settle();
    expect(useRightPanelStore.getState().pinnedScopeRef).toEqual({
      kind: "project",
      folderId: "folder-1",
    });

    useFoldersStore.setState({ foldersLoaded: true, folders: [] });
    await settle();
    expect(useRightPanelStore.getState().pinnedScopeRef).toEqual({
      kind: "project",
      folderId: "folder-1",
    });
  });
});

describe("sizing", () => {
  it("docks at the default width and floats when the chat floor cannot fit", () => {
    mount();
    expect(panel()!.getAttribute("data-floating")).toBeNull();

    act(() => useDesktopLayout.getState().setRightPanelWidth(1000));
    expect(panel()!.getAttribute("data-floating")).toBe("true");
  });

  it("clamps the width through the separator's keyboard resize", () => {
    useDesktopLayout.setState({ rightPanelWidth: RIGHT_PANEL_MIN_WIDTH });
    mount();
    const separator = container.querySelector<HTMLElement>('[role="separator"]')!;
    expect(separator.getAttribute("aria-valuemin")).toBe(String(RIGHT_PANEL_MIN_WIDTH));

    act(() =>
      separator.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })),
    );
    expect(useDesktopLayout.getState().rightPanelWidth).toBe(
      RIGHT_PANEL_MIN_WIDTH + RIGHT_PANEL_RESIZE_STEP,
    );

    // Below the minimum the store clamps rather than shrinking further.
    act(() =>
      separator.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
    );
    act(() =>
      separator.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
    );
    expect(useDesktopLayout.getState().rightPanelWidth).toBe(RIGHT_PANEL_MIN_WIDTH);
  });

  it("widens when the separator is dragged left", () => {
    useDesktopLayout.setState({ rightPanelWidth: 420 });
    mount();
    const separator = container.querySelector<HTMLElement>('[role="separator"]')!;

    act(() => {
      separator.dispatchEvent(
        new PointerEvent("pointerdown", { pointerId: 1, clientX: 800, bubbles: true }),
      );
      window.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 700 }));
      window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, clientX: 700 }));
    });

    expect(useDesktopLayout.getState().rightPanelWidth).toBe(520);
  });
});

describe("the workbench is not a second thread surface", () => {
  it("renders no chat tab strip, thread rows or workspace surfaces", () => {
    mount();
    expect(container.querySelectorAll('[role="tablist"]')).toHaveLength(1);
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(0);
    expect(container.querySelector('[data-testid="workspace-surface"]')).toBeNull();
    expect(container.querySelector('[data-testid="route-surface"]')).toBeNull();
    expect(container.querySelector("[data-thread-row]")).toBeNull();
  });

  it("imports no thread-list or Dockview surface, and the shell mounts one top strip", () => {
    const root = repoPath("web", "src", "features", "right-panel");
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.tsx?$/.test(entry.name)) files.push(full);
      }
    };
    walk(root);
    expect(files.length).toBeGreaterThan(0);

    const forbidden = [
      /useConversationsList/,
      /SidebarThreadRow/,
      /FoldersSection/,
      /DockviewWorkspace/,
      /VirtualizedTranscript/,
      /components\/TabStrip/,
      /requestSharedOpen|requestSharedClose/,
    ];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      for (const pattern of forbidden) {
        expect(source, `${path.relative(root, file)} must not match ${pattern}`).not.toMatch(
          pattern,
        );
      }
    }

    const shell = readFileSync(repoPath("web", "src", "app", "layout", "AppShell.tsx"), "utf8");
    // ONE top strip: project names + one Chats entry. The legacy duplicate
    // chat strip is retired; Dockview's own group tab bar is the lower surface.
    expect(shell.match(/<ContextTabs \/>/g)).toHaveLength(1);
    expect(shell.match(/<TabStrip\b/g)).toBeNull();
    // The shell composes exactly ONE workspace host. That host mounts one
    // Dockview per top workspace context on purpose; a direct Dockview in the
    // shell would be a second surface.
    expect(shell.match(/<WorkspaceContexts(?=[\s>])/g)).toHaveLength(1);
    expect(shell.match(/<DockviewWorkspace(?=[\s>])/g)).toBeNull();
    expect(shell.match(/<RightPanel \/>/g)).toHaveLength(1);
    // ...and the workbench is a sibling of <main>, not inside the Dockview layer.
    expect(shell.indexOf("<RightPanel />")).toBeGreaterThan(shell.indexOf("</main>"));
  });
});
