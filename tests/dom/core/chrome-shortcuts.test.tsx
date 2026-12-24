/**
 * Desktop keyboard shortcuts (ChromeShortcuts + the right-panel shortcut).
 *
 * Mounted in a MemoryRouter with the Tauri marker present (the controller is
 * desktop-only by design). The tab shortcuts are scoped to the DISPLAYED
 * context: with chats open in two projects, Ctrl+2 in Alpha must never jump to
 * Beta's chat. Ctrl+B toggles the sidebar, Ctrl+E the right workbench, and the
 * retired Ctrl+Shift+B chord does nothing.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const { MemoryRouter, useLocation } = await import("react-router");
const { ChromeShortcuts } = await import("@web/components/ChromeShortcuts.tsx");
const { useRightPanelShortcut } = await import(
  "@web/features/right-panel/state/useRightPanelShortcut.ts"
);
const { useChatTabsStore } = await import("@web/features/chat/state/chatTabs.ts");
const { useContextTabsStore, resetContextTabsForTests } = await import(
  "@web/features/workspace/state/contextTabsStore.ts"
);
const { usePreferencesStore } = await import("@web/features/preferences/state/preferencesStore.ts");
const { useDesktopLayout } = await import("@web/features/desktop/state/desktopLayout.ts");
const { registerContextTabOrderProvider, unregisterContextTabOrderProvider } = await import(
  "@web/features/workspace/state/workspaceContext.ts"
);

function RightPanelShortcutProbe() {
  useRightPanelShortcut();
  return null;
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="path" data-path={location.pathname} />;
}

let container: HTMLElement | null = null;
let root: Root | null = null;

function mount(): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container!);
    root.render(
      <MemoryRouter initialEntries={["/chat/a1"]}>
        <ChromeShortcuts />
        <RightPanelShortcutProbe />
        <LocationProbe />
      </MemoryRouter>,
    );
  });
}

function press(key: string, init: KeyboardEventInit = {}): void {
  act(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    );
  });
}

function path(): string | null {
  return (
    container?.querySelector<HTMLElement>('[data-testid="path"]')?.getAttribute("data-path") ?? null
  );
}

beforeEach(() => {
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  resetContextTabsForTests();
  usePreferencesStore.setState({
    snapshot: {
      revision: 1,
      sharedTabs: [
        { kind: "chat", ref: "a1" },
        { kind: "chat", ref: "a2" },
        { kind: "chat", ref: "b" },
      ],
    },
    hydration: "ready",
  } as never);
  useChatTabsStore.setState({
    localActiveKey: "chat:a1",
    hasLocalDraft: false,
    detachedRefs: {},
    membershipFailures: {},
    suppressedDelayedAdds: {},
  });
  useContextTabsStore.setState({
    activeContextId: "project:alpha",
    chatContextById: { a1: "project:alpha", a2: "project:alpha", b: "project:beta" },
  });
  useDesktopLayout.setState({ sidebarVisible: true, rightPanelVisible: false });
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  container?.remove();
  container = null;
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  resetContextTabsForTests();
});

describe("desktop keyboard shortcuts", () => {
  it("Ctrl+2 stays inside the displayed project (Alpha), never Beta", () => {
    mount();
    press("2");
    expect(useChatTabsStore.getState().localActiveKey).toBe("chat:a2");
    expect(path()).toBe("/chat/a2");
    press("1");
    expect(useChatTabsStore.getState().localActiveKey).toBe("chat:a1");
  });

  it("Ctrl+Tab cycles only the displayed project's tabs", () => {
    mount();
    press("Tab");
    expect(useChatTabsStore.getState().localActiveKey).toBe("chat:a2");
    press("Tab");
    expect(useChatTabsStore.getState().localActiveKey).toBe("chat:a1");
    press("Tab", { shiftKey: true });
    expect(useChatTabsStore.getState().localActiveKey).toBe("chat:a2");
  });

  it("Ctrl+1 follows the live Dockview visual order, not membership order", () => {
    // Dockview drag-reorder is window-local: the provider reports a2 first.
    const provider = () => ["chat:a2", "chat:a1"];
    registerContextTabOrderProvider("project:alpha", provider);
    try {
      mount();
      press("1");
      expect(useChatTabsStore.getState().localActiveKey).toBe("chat:a2");
      press("Tab");
      expect(useChatTabsStore.getState().localActiveKey).toBe("chat:a1");
    } finally {
      unregisterContextTabOrderProvider("project:alpha", provider);
    }
  });

  it("Ctrl+B toggles the sidebar", () => {
    mount();
    expect(useDesktopLayout.getState().sidebarVisible).toBe(true);
    press("b");
    expect(useDesktopLayout.getState().sidebarVisible).toBe(false);
    press("b");
    expect(useDesktopLayout.getState().sidebarVisible).toBe(true);
  });

  it("Ctrl+E toggles the right workbench and the retired Ctrl+Shift+B does not", () => {
    mount();
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(false);
    press("e");
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(true);
    // The retired chord must not toggle (nor double-toggle) the panel.
    press("B", { shiftKey: true });
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(true);
    press("e");
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(false);
  });
});
