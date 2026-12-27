/**
 * R2 closeout: Dockview `+` New Chat via official rightHeaderActionsComponent.
 * Opens a draft in the owning context (window-local selection, no shared
 * preference write) and renders only on the active group.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const { MemoryRouter, useLocation } = await import("react-router");
const { createDockviewHeaderActions } = await import(
  "@web/features/workspace/components/DockviewHeaderActions"
);
const { useChatTabsStore } = await import("@web/features/chat/state/chatTabs");
const { useContextTabsStore, resetContextTabsForTests } = await import(
  "@web/features/workspace/state/contextTabsStore"
);

let container: HTMLDivElement | null = null;
let root: Root | null = null;

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="path" data-path={location.pathname} />;
}

function render(isGroupActive: boolean, contextKey = "project:alpha") {
  const Actions = createDockviewHeaderActions(contextKey);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      <MemoryRouter initialEntries={["/chat/conv-1"]}>
        <LocationProbe />
        <Actions
          isGroupActive={isGroupActive}
          api={{} as never}
          containerApi={{} as never}
          panels={[]}
          activePanel={undefined}
          group={{} as never}
          headerPosition="top"
        />
      </MemoryRouter>,
    ),
  );
  return container;
}

beforeEach(() => {
  resetContextTabsForTests();
  useChatTabsStore.setState({
    localActiveKey: "chat:conv-1",
    hasLocalDraft: false,
    detachedRefs: {},
    membershipFailures: {},
    suppressedDelayedAdds: {},
  });
  useContextTabsStore.setState({ activeContextId: "chats", openContextIds: [] });
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  resetContextTabsForTests();
});

describe("Dockview right header actions", () => {
  it("opens a new draft in the owning context on click", () => {
    const el = render(true, "project:alpha");
    const button = el.querySelector<HTMLElement>('[data-testid="dockview-new-chat"]')!;
    expect(button).not.toBeNull();
    expect(button.getAttribute("aria-label")).toBe("New Chat");
    act(() => button.dispatchEvent(new MouseEvent("click", { bubbles: true })));

    expect(el.querySelector('[data-testid="path"]')!.getAttribute("data-path")).toBe("/chat/new");
    expect(useChatTabsStore.getState().hasLocalDraft).toBe(true);
    expect(useContextTabsStore.getState().activeContextId).toBe("project:alpha");
    expect(useContextTabsStore.getState().openContextIds).toContain("project:alpha");
  });

  it("renders nothing on an inactive group", () => {
    const el = render(false);
    expect(el.querySelector('[data-testid="dockview-new-chat"]')).toBeNull();
  });
});
