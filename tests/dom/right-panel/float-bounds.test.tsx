/**
 * Floating workbench bounds (P1 follow-up): at a narrow viewport the floating
 * workbench is bounded so it never crosses the ActivityBar. When the navigator
 * and the workbench cannot share the window, the LAST user action wins:
 * opening the workbench collapses the navigator transiently; opening the
 * navigator suppresses the workbench. Neither directive writes the persisted
 * preferences.
 *
 * The first half mounts the panel on its own with the conversation probe
 * mocked - only the workbench geometry is under test there, and the ActivityBar
 * boundary is asserted from the rendered width (no layout engine in
 * happy-dom). The second half mounts the REAL AppShell (theme provider +
 * router only; the conversation probe stays mocked) to prove the shell applies
 * the same directives and that the sidebar toggle undoes a transient collapse.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

mock.module("@web/features/chat/state/conversationExistence", () => ({
  probeConversation: () => Promise.resolve({ status: "unknown", data: null }),
  classifyExistence: () => "unknown",
  reconcileConversations: async (ids: string[]) => new Map(ids.map((id) => [id, "unknown"])),
  ConversationNotFoundError: class ConversationNotFoundError extends Error {},
}));

const { RightPanel } = await import("@web/features/right-panel/RightPanel.tsx");
const { useDesktopLayout } = await import("@web/features/desktop/state/desktopLayout.ts");
const { useChatTabsStore } = await import("@web/features/chat/state/chatTabs.ts");
const { useFoldersStore } = await import("@web/features/folders/state/foldersStore.ts");
const { ACTIVITY_BAR_WIDTH, RIGHT_PANEL_DEFAULT_WIDTH, RIGHT_PANEL_MAX_WIDTH } = await import(
  "@web/lib/window-chrome.ts"
);
const { MemoryRouter, Route, Routes } = await import("react-router");
const { ThemeProvider } = await import("@web/components/theme-provider.tsx");
const { AppShell } = await import("@web/app/layout/AppShell.tsx");
const { resolveRightPanelLayout } = await import("@web/features/right-panel/layout.ts");

const NARROW_WINDOW_WIDTH = 480;
const WIDE_WINDOW_WIDTH = 1280;

let container: HTMLElement;
let root: Root;

function setWindowWidth(width: number): void {
  window.innerWidth = width;
}

function mount(): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(<RightPanel />);
  });
}

function panel(): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-testid="right-panel"]');
}

/** The rendered workbench width, read from the local CSS-variable override. */
function panelWidth(): number {
  return Number.parseFloat(panel()!.style.getPropertyValue("--right-panel-width"));
}

/**
 * The real shell: AppShell under the theme provider and a minimal route
 * context. Stores, Sidebar and RightPanel are the production composition;
 * only the backend conversation probe is mocked.
 */
function mountShell(): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/chat/conv-1"]}>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<div data-testid="route-child" />} />
              <Route path="chat/:threadId" element={<div data-testid="route-child" />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );
  });
}

/** The sidebar's own resize handle: present only while the sidebar renders. */
function sidebar(): HTMLElement | null {
  return container.querySelector<HTMLElement>('[aria-label="Resize sidebar"]');
}

/** The sidebar header band (the locate-active button's parent). */
function sidebarHeader(): HTMLElement | null {
  return (
    container.querySelector<HTMLElement>('button[title="Locate active conversation"]')
      ?.parentElement ?? null
  );
}

/** The always-mounted workbench toggle in the top-right chrome cluster. */
function workbenchToggle(): HTMLElement {
  const button = container.querySelector<HTMLElement>('button[aria-label="Toggle workbench"]');
  if (!button) throw new Error("workbench toggle not rendered");
  return button;
}

/** The top-left sidebar toggle (its accessible name is the sr-only tooltip). */
function sidebarToggle(): HTMLElement | null {
  return (
    [...container.querySelectorAll<HTMLElement>("button[aria-pressed]")].find((button) =>
      button.textContent?.toLowerCase().includes("sidebar"),
    ) ?? null
  );
}

function click(element: HTMLElement): void {
  act(() => element.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

function pressShortcut(): void {
  act(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "b", ctrlKey: true, shiftKey: true, bubbles: true }),
    );
  });
}

/** What the device-local layout actually persisted (the transient signal must not be here). */
function persistedLayout(): Record<string, unknown> {
  const raw = JSON.parse(localStorage.getItem("tbai:desktopLayout") ?? "{}") as {
    state?: Record<string, unknown>;
  };
  return raw.state ?? {};
}

beforeEach(() => {
  setWindowWidth(WIDE_WINDOW_WIDTH);
  useDesktopLayout.setState({
    sidebarVisible: true,
    rightPanelVisible: true,
    rightPanelTab: "preview",
    rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
    narrowPriority: "workbench",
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
  setWindowWidth(WIDE_WINDOW_WIDTH);
});

describe("floating workbench bounds", () => {
  it("keeps the stored width while docked at a wide viewport", () => {
    mount();
    expect(panel()!.getAttribute("data-floating")).toBeNull();
    expect(panelWidth()).toBe(RIGHT_PANEL_DEFAULT_WIDTH);
  });

  it("never crosses the ActivityBar boundary at a narrow viewport", () => {
    useDesktopLayout.setState({ sidebarVisible: false, rightPanelWidth: RIGHT_PANEL_MAX_WIDTH });
    setWindowWidth(NARROW_WINDOW_WIDTH);
    mount();

    const aside = panel()!;
    expect(aside.getAttribute("data-floating")).toBe("true");
    expect(panelWidth()).toBe(NARROW_WINDOW_WIDTH - ACTIVITY_BAR_WIDTH);
    expect(panelWidth()).toBeLessThanOrEqual(NARROW_WINDOW_WIDTH - ACTIVITY_BAR_WIDTH);
    // Only the rendered width is bounded; the stored preference is untouched.
    expect(useDesktopLayout.getState().rightPanelWidth).toBe(RIGHT_PANEL_MAX_WIDTH);
  });

  it("renders the workbench on workbench priority even while the navigator stays open", () => {
    useDesktopLayout.setState({
      rightPanelWidth: RIGHT_PANEL_MAX_WIDTH,
      narrowPriority: "workbench",
    });
    setWindowWidth(NARROW_WINDOW_WIDTH);
    mount();

    expect(panel()).not.toBeNull();
    expect(panel()!.getAttribute("data-floating")).toBe("true");
    expect(panelWidth()).toBe(NARROW_WINDOW_WIDTH - ACTIVITY_BAR_WIDTH);
    // Transient: the persisted sidebar preference is untouched.
    expect(useDesktopLayout.getState().sidebarVisible).toBe(true);
  });

  it("yields the workbench on sidebar priority and restores it when the navigator closes", () => {
    useDesktopLayout.setState({
      rightPanelWidth: RIGHT_PANEL_MAX_WIDTH,
      narrowPriority: "sidebar",
    });
    setWindowWidth(NARROW_WINDOW_WIDTH);
    mount();

    expect(panel()).toBeNull();
    // Transient: the workbench preference is untouched.
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(true);

    act(() => useDesktopLayout.setState({ sidebarVisible: false }));
    expect(panel()).not.toBeNull();
    expect(panel()!.getAttribute("data-floating")).toBe("true");
    expect(panelWidth()).toBe(NARROW_WINDOW_WIDTH - ACTIVITY_BAR_WIDTH);
  });
});

describe("the shell applies the workbench's transient directives", () => {
  it("collapses the sidebar at a narrow viewport without writing the preference", () => {
    useDesktopLayout.setState({ rightPanelWidth: RIGHT_PANEL_MAX_WIDTH });
    setWindowWidth(NARROW_WINDOW_WIDTH);
    mountShell();

    // The directive the workbench resolves for these inputs is genuinely set...
    const state = useDesktopLayout.getState();
    expect(
      resolveRightPanelLayout({
        windowWidth: NARROW_WINDOW_WIDTH,
        sidebarVisible: state.sidebarVisible,
        sidebarWidth: state.sidebarWidth,
        rightPanelWidth: state.rightPanelWidth,
        narrowPriority: state.narrowPriority,
      }).collapseSidebar,
    ).toBe(true);

    // ...the shell applies it to the sidebar...
    expect(sidebar()).toBeNull();
    // ...and it stays transient: the persisted preference is untouched.
    expect(useDesktopLayout.getState().sidebarVisible).toBe(true);
  });

  it("restores the sidebar as soon as the workbench is hidden", () => {
    useDesktopLayout.setState({ rightPanelWidth: RIGHT_PANEL_MAX_WIDTH });
    setWindowWidth(NARROW_WINDOW_WIDTH);
    mountShell();
    expect(sidebar()).toBeNull();

    act(() => useDesktopLayout.setState({ rightPanelVisible: false }));

    expect(sidebar()).not.toBeNull();
    expect(useDesktopLayout.getState().sidebarVisible).toBe(true);
  });

  it("keeps the sidebar while the workbench docks at a wide viewport", () => {
    mountShell();
    expect(sidebar()).not.toBeNull();
    expect(panel()).not.toBeNull();
  });

  it("does not reserve the left chrome width in the sidebar header", () => {
    mountShell();
    const header = sidebarHeader();
    expect(header).not.toBeNull();
    // The stale corner-overlay reserve is gone...
    expect(header!.className).not.toContain("pl-[var(--left-chrome-width)]");
    // ...while the header's own geometry survives.
    expect(header!.className).toContain("h-[var(--title-bar-height)]");
    expect(header!.className).toContain("pr-2");
  });
});

describe("last action wins at a narrow viewport", () => {
  it("opening the workbench shows it; opening the navigator afterwards yields it", () => {
    useDesktopLayout.setState({ rightPanelVisible: false, rightPanelWidth: RIGHT_PANEL_MAX_WIDTH });
    setWindowWidth(NARROW_WINDOW_WIDTH);
    mountShell();

    // Contest starts with the navigator open and the workbench closed.
    expect(sidebar()).not.toBeNull();
    expect(panel()).toBeNull();

    // Last action: open the workbench -> the navigator gives way and the
    // workbench renders bounded by the ActivityBar.
    act(() => useDesktopLayout.getState().toggleRightPanel());
    expect(sidebar()).toBeNull();
    expect(panel()).not.toBeNull();
    expect(panelWidth()).toBe(NARROW_WINDOW_WIDTH - ACTIVITY_BAR_WIDTH);
    // Transient: both preferences still say visible.
    expect(useDesktopLayout.getState().sidebarVisible).toBe(true);
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(true);

    // Last action: the sidebar toggle -> one click brings the navigator back
    // and the floating workbench yields. No preference is flipped.
    act(() => useDesktopLayout.getState().toggleSidebar());
    expect(sidebar()).not.toBeNull();
    expect(panel()).toBeNull();
    expect(useDesktopLayout.getState().sidebarVisible).toBe(true);
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(true);

    // The priority is session-only: it never reaches persisted layout.
    expect(persistedLayout().narrowPriority).toBeUndefined();
    expect(useDesktopLayout.getState().narrowPriority).toBe("sidebar");
  });

  it("opening the workbench again takes the priority back", () => {
    useDesktopLayout.setState({ rightPanelVisible: false, narrowPriority: "sidebar" });
    setWindowWidth(NARROW_WINDOW_WIDTH);
    mountShell();

    act(() => useDesktopLayout.getState().setRightPanelVisible(true));

    expect(sidebar()).toBeNull();
    expect(panel()).not.toBeNull();
    expect(useDesktopLayout.getState().narrowPriority).toBe("workbench");
  });
});

describe("the workbench toggle restores a suppressed workbench in one click", () => {
  /**
   * The suppressed state: the workbench preference is true, but the navigator
   * holds the narrow priority, so nothing renders. The toggle used to flip the
   * preference off (a no-visible-effect click) and need a second click to show
   * anything; it must instead mean "bring it back" in one click, exactly like
   * the sidebar toggle, without writing a preference.
   */
  function mountSuppressed(): void {
    useDesktopLayout.setState({
      sidebarVisible: true,
      rightPanelVisible: true,
      rightPanelWidth: RIGHT_PANEL_MAX_WIDTH,
      narrowPriority: "sidebar",
    });
    setWindowWidth(NARROW_WINDOW_WIDTH);
    mountShell();
    expect(panel()).toBeNull();
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(true);
  }

  it("restores it from the top-bar toggle without touching preferences", () => {
    mountSuppressed();
    // The button reports EFFECTIVE visibility, not the stored preference.
    expect(workbenchToggle().getAttribute("aria-pressed")).toBe("false");
    expect(sidebarToggle()!.getAttribute("aria-pressed")).toBe("true");

    click(workbenchToggle());

    expect(panel()).not.toBeNull();
    expect(panel()!.getAttribute("data-floating")).toBe("true");
    // One click: the preference stayed true; only the transient priority moved.
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(true);
    expect(useDesktopLayout.getState().narrowPriority).toBe("workbench");
    expect(workbenchToggle().getAttribute("aria-pressed")).toBe("true");
    // The navigator now yields for this frame; its toggle says so too.
    expect(sidebar()).toBeNull();
    expect(sidebarToggle()!.getAttribute("aria-pressed")).toBe("false");
    // Persisted preferences are unchanged - the priority is session-only.
    expect(persistedLayout().rightPanelVisible).toBe(true);
    expect(persistedLayout().narrowPriority).toBeUndefined();
  });

  it("restores it with one Ctrl+Shift+B press", () => {
    mountSuppressed();

    pressShortcut();

    expect(panel()).not.toBeNull();
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(true);
    expect(useDesktopLayout.getState().narrowPriority).toBe("workbench");
    expect(persistedLayout().rightPanelVisible).toBe(true);
  });
});
