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
    return deferredProbe ? deferredProbe.promise : Promise.resolve(nextProbe);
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

beforeEach(() => {
  nextProbe = { status: "unknown", data: null };
  probeCalls = [];
  deferredProbe = null;
  useDesktopLayout.setState({
    sidebarVisible: true,
    rightPanelVisible: true,
    rightPanelTab: "preview",
    rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
  });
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
  if (root) act(() => root.unmount());
  container?.remove();
});

describe("the workbench renders and hides", () => {
  it("renders the workbench with Preview active by default", () => {
    mount();
    const aside = panel();
    expect(aside).not.toBeNull();
    expect(aside!.getAttribute("aria-label")).toBe("Workbench");
    expect(container.querySelector('[data-testid="right-panel-preview"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="right-panel-browser"]')).toBeNull();

    const tabs = [...container.querySelectorAll('[role="tab"]')];
    expect(tabs.map((t) => t.textContent)).toEqual(["Preview", "Browser"]);
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("false");
  });

  it("switches tabs through the store and unmounts the inactive surface", () => {
    mount();
    const browserTab = container.querySelector<HTMLElement>("#right-panel-tab-browser")!;
    act(() => browserTab.dispatchEvent(new MouseEvent("click", { bubbles: true })));

    expect(useDesktopLayout.getState().rightPanelTab).toBe("browser");
    expect(container.querySelector('[data-testid="right-panel-browser"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="right-panel-preview"]')).toBeNull();
    expect(container.querySelector("#right-panel-tab-browser")!.getAttribute("aria-selected")).toBe(
      "true",
    );

    // Device-local persistence: the choice survives a reload of the store.
    const persisted = JSON.parse(localStorage.getItem("tbai:desktopLayout") ?? "{}") as {
      state?: { rightPanelTab?: string };
    };
    expect(persisted.state?.rightPanelTab).toBe("browser");
  });

  it("moves between tabs with the arrow keys", () => {
    mount();
    const previewTab = container.querySelector<HTMLElement>("#right-panel-tab-preview")!;
    act(() => {
      previewTab.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(useDesktopLayout.getState().rightPanelTab).toBe("browser");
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

  it("reads Global for a simple chat", async () => {
    nextProbe = { status: "exists", data: { workspaceMode: "simple", workspaceFolderId: null } };
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    mount();
    await settle();

    expect(scopePill()?.textContent).toBe("Global");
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

  it("reads Global with no active conversation or a draft", async () => {
    mount();
    await settle();
    expect(scopePill()?.textContent).toBe("Global");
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

  it("resolves Global only for a confirmed gone conversation", async () => {
    nextProbe = { status: "gone", data: null };
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    mount();
    await settle();

    expect(scopePill()?.getAttribute("data-scope-pending")).toBeNull();
    expect(scopePill()?.textContent).toBe("Global");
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
      expect(scopePill()?.textContent).toBe("Global");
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
    expect(scopePill()?.textContent).toBe("Global");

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
    expect(scopePill()?.textContent).toBe("Global");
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
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(2);
    expect(container.querySelector('[data-testid="workspace-surface"]')).toBeNull();
    expect(container.querySelector('[data-testid="route-surface"]')).toBeNull();
    expect(container.querySelector("[data-thread-row]")).toBeNull();
  });

  it("imports no thread-list or Dockview surface, and the shell keeps the global TabStrip", () => {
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
    // The global strip is NOT retired in P1: the parity matrix gates that.
    expect(shell.match(/<TabStrip \/>/g)).toHaveLength(1);
    // `(?=[\s>])` so the `useRef<DockviewWorkspaceHandle>` type argument does
    // not count as a second instance.
    expect(shell.match(/<DockviewWorkspace(?=[\s>])/g)).toHaveLength(1);
    expect(shell.match(/<RightPanel \/>/g)).toHaveLength(1);
    // ...and the workbench is a sibling of <main>, not inside the Dockview layer.
    expect(shell.indexOf("<RightPanel />")).toBeGreaterThan(shell.indexOf("</main>"));
  });
});
