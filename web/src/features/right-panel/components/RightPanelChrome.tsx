import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useRef } from "react";
import type { WorkspaceRef } from "@shared/workspaceRef";
import { Bot, PanelRightClose, Plus, X } from "lucide-react";
import { cn } from "../../../lib/utils";
import { rightPanelConfig } from "../config";
import { useDesktopLayout } from "../../desktop/state/desktopLayout";
import { useRightPanelStore, type WorkbenchTab } from "../state/rightPanelStore";
import { closeBrowserTabRecordOnServer, listBrowserTabsOnServer } from "../state/browserTabsApi";
import { selectBrowserTab } from "../browser/browserControlApi";
import {
  scopeKeyOf,
  scopeRefOf,
  type ActiveWorkbenchScope,
} from "../state/useActiveWorkbenchScope";
import { openWorkbenchContent } from "../state/workbenchContent";
import { RightPanelScopePill } from "./RightPanelScopePill";

const CHROME_BUTTON_CLASS =
  "flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40";

/**
 * Id of the single active-content tabpanel. Every tab's `aria-controls` points
 * here; the panel's `aria-labelledby` points back at the active tab.
 */
export const RIGHT_PANEL_TABPANEL_ID = "right-panel-tabpanel";

/** DOM id of one tab button (the tabpanel's `aria-labelledby` target). */
export function rightPanelTabDomId(tabId: string): string {
  return `right-panel-tab-${tabId}`;
}

/**
 * Re-read one scope's live native tab list into the store after a refused
 * select, so a dead socket cannot leave the strip optimistically wrong.
 * A failed read is logged by the API helper and syncs nothing - it is not
 * evidence that the scope has no tabs.
 */
async function resyncBrowserTabs(scope: WorkspaceRef): Promise<void> {
  const nativeTabs = await listBrowserTabsOnServer(scope);
  if (nativeTabs) useRightPanelStore.getState().syncBrowserTabs(scope, nativeTabs);
}

/** Short human label for one workbench tab. */
export function workbenchTabLabel(tab: WorkbenchTab): string {
  if (tab.kind === "artifact") {
    return tab.title ?? rightPanelConfig.copy.artifactTitle;
  }
  if (tab.title) return tab.title;
  if (tab.url) {
    try {
      return new URL(tab.url).host;
    } catch {
      return tab.url;
    }
  }
  return rightPanelConfig.copy.newTab;
}

function WorkbenchTabButton({
  tab,
  active,
  onActivate,
  onClose,
}: {
  tab: WorkbenchTab;
  active: boolean;
  onActivate: () => void;
  onClose: () => void;
}) {
  const label = workbenchTabLabel(tab);
  const agentOwned = tab.kind === "browser" && tab.owner === "agent";
  // APG Tabs: the tab is the inner button, and the close button is its SIBLING
  // in a non-interactive wrapper - a `role="tab"` must never contain another
  // interactive element. Roving tabindex: only the active tab is in tab order;
  // the close button is reachable by pointer only (`tabIndex={-1}`).
  return (
    <div
      data-tab-id={tab.id}
      data-tab-kind={tab.kind}
      data-tab-owner={tab.kind === "browser" ? (tab.owner ?? "user") : undefined}
      title={label}
      className={cn(
        "flex min-w-0 max-w-40 shrink-0 items-center gap-1 rounded px-2 py-0.5 text-xs transition-colors duration-150",
        active
          ? "bg-background text-foreground shadow-sm"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      <button
        type="button"
        role="tab"
        id={rightPanelTabDomId(tab.id)}
        aria-selected={active}
        aria-controls={RIGHT_PANEL_TABPANEL_ID}
        tabIndex={active ? 0 : -1}
        onClick={onActivate}
        className="min-w-0 rounded outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <span className="truncate">{label}</span>
      </button>
      {agentOwned ? (
        <span
          data-agent-tab="true"
          title={rightPanelConfig.copy.agentTab}
          className="flex shrink-0 items-center text-muted-foreground"
        >
          <Bot aria-hidden="true" className="size-3" />
          <span className="sr-only">{rightPanelConfig.copy.agentTab}</span>
        </span>
      ) : null}
      <button
        type="button"
        tabIndex={-1}
        data-tab-close={tab.id}
        aria-label={`${rightPanelConfig.copy.closeTab}: ${label}`}
        onClick={onClose}
        className="flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground/80 outline-none hover:bg-muted hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
      >
        <X aria-hidden="true" className="size-3" />
      </button>
    </div>
  );
}

/**
 * Browser-style workbench chrome: `[Scope pill + Pin] [Tabs ×] [+] [Collapse]`.
 *
 * The tab strip is this feature's own small model over `rightPanelStore` - not
 * a second layout engine and not a second Dockview. Collapsing only flips
 * `rightPanelVisible`; it never closes a browser daemon, discards tab state or
 * touches the chat, and no tab action writes `chatTabs` or the chat route.
 */
export function RightPanelChrome({
  scope,
  pinned,
}: {
  scope: ActiveWorkbenchScope;
  pinned: boolean;
}) {
  const setRightPanelVisible = useDesktopLayout((s) => s.setRightPanelVisible);
  const scopeKey = scopeKeyOf(scope);
  const scopeRef = scopeRefOf(scope);
  const bucket = useRightPanelStore((s) => (scopeKey ? s.scopes[scopeKey] : undefined));
  const activateTab = useRightPanelStore((s) => s.activateTab);
  const closeTab = useRightPanelStore((s) => s.closeTab);
  const tabs = bucket?.tabs ?? [];
  const activeTabId = bucket?.activeTabId ?? null;

  const openNewTab = () => {
    if (!scopeRef) return;
    openWorkbenchContent(scopeRef, { kind: "browser", url: "" });
  };

  /**
   * Close one tab locally and, for a Browser tab, ask the backend to close it
   * too: the last tab ends the daemon while its Chrome profile stays on disk.
   * A URL-only tab has no native id yet, so the API resolves it from the live
   * list (or closes the scope when it was the last one). A failed request is
   * logged by the API helper and never blocks the local close.
   */
  const closeWorkbenchTab = (tab: WorkbenchTab) => {
    if (!scopeRef) return;
    if (tab.kind === "browser") {
      const browserTabs = tabs.filter((entry) => entry.kind === "browser");
      const isLastBrowserTab = browserTabs.length === 1 && browserTabs[0]?.id === tab.id;
      void closeBrowserTabRecordOnServer(scopeRef, tab, isLastBrowserTab);
    }
    closeTab(scopeRef, tab.id);
  };

  const newTabButtonRef = useRef<HTMLButtonElement>(null);

  /**
   * Activate one tab locally and, for a Browser tab that already has a native
   * identity, tell the backend so the stream follows the selection. The local
   * switch stays instant (optimistic): a failed select is logged by the API
   * helper and immediately re-reads the scope's live tab list, so the strip
   * cannot stay optimistically wrong. Artifact tabs and blank/URL-only tabs
   * have no native ref and send nothing.
   */
  const activateWorkbenchTab = (tab: WorkbenchTab) => {
    const scope = scopeRef;
    if (!scope) return;
    activateTab(scope, tab.id);
    if (tab.kind === "browser" && tab.agentBrowserTabRef) {
      const targetId = tab.agentBrowserTabRef;
      void selectBrowserTab(scope, targetId).then((selected) => {
        if (!selected) return resyncBrowserTabs(scope);
      });
    }
  };

  /** Activate one tab and move the roving focus to its button. */
  const activateAndFocus = (tabId: string) => {
    const tab = tabs.find((entry) => entry.id === tabId);
    if (!tab) return;
    activateWorkbenchTab(tab);
    document.getElementById(rightPanelTabDomId(tabId))?.focus();
  };

  // APG Tabs keyboard support: arrows move with wrap-around, Home/End jump to
  // the edges and Delete closes the focused tab, moving focus to its neighbour.
  const onTabListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!scopeRef || tabs.length === 0) return;
    const index = Math.max(
      0,
      tabs.findIndex((tab) => tab.id === activeTabId),
    );
    switch (event.key) {
      case "ArrowLeft":
      case "ArrowRight": {
        event.preventDefault();
        const delta = event.key === "ArrowRight" ? 1 : -1;
        const next = tabs[(index + delta + tabs.length) % tabs.length];
        if (next) activateAndFocus(next.id);
        return;
      }
      case "Home": {
        event.preventDefault();
        const first = tabs[0];
        if (first) activateAndFocus(first.id);
        return;
      }
      case "End": {
        event.preventDefault();
        const last = tabs[tabs.length - 1];
        if (last) activateAndFocus(last.id);
        return;
      }
      case "Delete": {
        event.preventDefault();
        const current = tabs[index];
        if (!current) return;
        const neighbour = tabs[index + 1] ?? tabs[index - 1] ?? null;
        closeWorkbenchTab(current);
        // The neighbour keeps its DOM identity across the re-render (keyed by
        // tab id), so focusing it now survives; with no tab left, focus the
        // add button instead of dropping focus on the floor.
        if (neighbour) document.getElementById(rightPanelTabDomId(neighbour.id))?.focus();
        else newTabButtonRef.current?.focus();
        return;
      }
    }
  };

  return (
    <header className="flex h-[var(--title-bar-height)] shrink-0 items-center gap-1.5 border-b border-border/60 px-2">
      <RightPanelScopePill scope={scope} pinned={pinned} />
      <div
        role="tablist"
        aria-label={rightPanelConfig.copy.tabsLabel}
        onKeyDown={onTabListKeyDown}
        className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto"
      >
        {tabs.map((tab) => (
          <WorkbenchTabButton
            key={tab.id}
            tab={tab}
            active={tab.id === activeTabId}
            onActivate={() => activateWorkbenchTab(tab)}
            onClose={() => {
              closeWorkbenchTab(tab);
            }}
          />
        ))}
      </div>
      <button
        type="button"
        ref={newTabButtonRef}
        onClick={openNewTab}
        disabled={!scopeRef}
        title={rightPanelConfig.copy.newTab}
        aria-label={rightPanelConfig.copy.newTab}
        className={CHROME_BUTTON_CLASS}
      >
        <Plus aria-hidden="true" className="size-3.5" />
      </button>
      <button
        type="button"
        onClick={() => setRightPanelVisible(false)}
        title={rightPanelConfig.copy.collapse}
        aria-label={rightPanelConfig.copy.collapse}
        className={CHROME_BUTTON_CLASS}
      >
        <PanelRightClose aria-hidden="true" className="size-3.5" />
      </button>
    </header>
  );
}
