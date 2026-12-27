/**
 * R2 activity indicators: live-only states on top Project tabs and Dockview
 * chat tabs, clearing when the live source ends, dropping on reconnect, and
 * never stealing focus or changing a tab's accessible name.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const { ContextTabsView } = await import("@web/features/workspace/components/ContextTabs");
const { ActivityIndicator, aggregateActivity } = await import(
  "@web/features/workspace/components/ActivityIndicator"
);
const { resolveActivityConversationId } = await import(
  "@web/features/workspace/components/DockviewChatTab"
);
const { useConversationActivityStore } = await import(
  "@web/features/chat/state/conversationActivity"
);
const { createDraftAlias, DRAFT_PANEL_ID } = await import("@web/features/workspace/draftAlias");

const noop = () => {};
let container: HTMLDivElement | null = null;
let root: Root | null = null;

function render(element: React.ReactElement): HTMLDivElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(element));
  return container;
}

function view(activity: "needs-approval" | "running" | "failed" | null) {
  return (
    <ContextTabsView
      projects={[{ id: "a", label: "Alpha", activity }]}
      dismissedProjects={[]}
      selectedFolderId="a"
      folderError={false}
      pendingProjectId={null}
      metadataError={false}
      onSelectProject={noop}
      onSelectChats={noop}
      onCloseProject={noop}
      onReopenProject={noop}
      onRetryFolders={noop}
      onRetryMetadata={noop}
    />
  );
}

beforeEach(() => {
  useConversationActivityStore.setState({ entries: {} });
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  useConversationActivityStore.setState({ entries: {} });
});

describe("top Project tab activity", () => {
  for (const state of ["needs-approval", "running", "failed"] as const) {
    it(`renders ${state} as a status sibling without changing the tab's accessible name`, () => {
      const el = render(view(state));
      const tab = el.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!;
      expect(tab.textContent).toBe("Alpha");
      expect(tab.getAttribute("aria-label")).toBeNull();
      const indicator = el.querySelector<HTMLElement>(`[data-activity="${state}"]`);
      expect(indicator).not.toBeNull();
      expect(indicator!.getAttribute("role")).toBe("status");
      expect(indicator!.getAttribute("aria-live")).toBe("polite");
      expect(indicator!.textContent).toBeTruthy();
      // Indicator is a sibling of the tab button, never inside it.
      expect(tab.contains(indicator)).toBe(false);
    });
  }

  it("keeps one persistent live region and clears its content when the live source ends", () => {
    const el = render(view("running"));
    const alphaTab = el.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!;
    const status = alphaTab.parentElement!.querySelector<HTMLElement>('[role="status"]')!;
    expect(status.getAttribute("data-activity")).toBe("running");
    expect(status.textContent).toBe("Running");
    act(() => root!.render(view(null)));
    // Same live-region node stays mounted; only its content/state changes.
    expect(alphaTab.parentElement!.querySelector('[role="status"]')).toBe(status);
    expect(status.getAttribute("data-activity")).toBeNull();
    expect(status.textContent).toBe("");
    expect(document.activeElement).not.toBe(alphaTab);
  });

  it("aggregates by priority needs-approval > running > failed", () => {
    expect(
      aggregateActivity([
        { execution: "failed", health: "ok", updatedAt: 1, engine: "direct" },
        { execution: "running", health: "ok", updatedAt: 1, engine: "direct" },
        {
          execution: "running",
          health: "ok",
          updatedAt: 1,
          engine: "opencode",
          waitingForUser: true,
        },
      ]),
    ).toBe("needs-approval");
    expect(aggregateActivity([])).toBeNull();
  });
});

describe("Dockview chat tab activity resolution", () => {
  it("resolves a canonical panel id and clears on reconnect", () => {
    const alias = createDraftAlias();
    expect(resolveActivityConversationId(alias, "chat:conv-1")).toBe("conv-1");
    useConversationActivityStore.getState().publish("conv-1", { execution: "running" });
    expect(useConversationActivityStore.getState().get("conv-1")?.execution).toBe("running");
    act(() => useConversationActivityStore.getState().clear("conv-1"));
    expect(useConversationActivityStore.getState().get("conv-1")).toBeUndefined();
  });

  it("resolves chat:new through the draft alias to the materialized conversation", () => {
    const alias = createDraftAlias();
    expect(resolveActivityConversationId(alias, DRAFT_PANEL_ID)).toBeNull();
    alias.bindMaterialized("chat:conv-mat");
    expect(resolveActivityConversationId(alias, DRAFT_PANEL_ID)).toBe("conv-mat");
    useConversationActivityStore.getState().publish("conv-mat", {
      execution: "running",
      waitingForUser: true,
    });
    render(<ActivityIndicator state="needs-approval" />);
    expect(container!.querySelector('[data-activity="needs-approval"]')).not.toBeNull();
  });
});
