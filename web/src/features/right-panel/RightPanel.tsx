import type { CSSProperties } from "react";
import { Layers } from "lucide-react";
import { cn } from "../../lib/utils";
import { rightPanelConfig } from "./config";
import { useDesktopLayout } from "../desktop/state/desktopLayout";
import { resolveRightPanelLayout } from "./layout";
import { useViewportWidth } from "./useViewportWidth";
import {
  RIGHT_PANEL_TABPANEL_ID,
  RightPanelChrome,
  rightPanelTabDomId,
} from "./components/RightPanelChrome";
import { RightPanelResizeHandle } from "./components/RightPanelResizeHandle";
import { BrowserSurface } from "./components/BrowserSurface";
import { ArtifactSurface } from "./components/ArtifactSurface";
import { useRightPanelStore } from "./state/rightPanelStore";
import {
  scopeKeyOf,
  scopeRefOf,
  useDisplayedWorkbenchScope,
  useWorkbenchScopePruning,
  type ActiveWorkbenchScope,
} from "./state/useActiveWorkbenchScope";
import { openWorkbenchContent } from "./state/workbenchContent";

/**
 * Hoisted right workbench - a flex sibling of `<main>` in `AppShell`, never
 * inside Dockview or the virtualized transcript.
 *
 * Visibility is UI-only. When hidden this returns `null`, so the whole panel
 * content unmounts (a future Browser stream pauses) while chat tabs, the chat
 * route and every chat runtime stay untouched. It never writes to `chatTabs`.
 *
 * Sizing: the pane is docked while the chat keeps its `CHAT_FLOOR_WIDTH`; on
 * windows too narrow for navigator + chat + workbench it floats over the chat
 * instead of squeezing it below the floor. A floating pane is additionally
 * bounded so it never covers the ActivityBar or the left navigator. When the
 * window cannot hold both panes, the last user action wins: opening the
 * workbench collapses the navigator transiently, and opening the navigator
 * suppresses the workbench - neither writes a persisted preference.
 */
export function RightPanel() {
  // Confirmed-only project pruning runs even while the panel is hidden: it is
  // driven by the folder registry's authoritative list, never by visibility.
  useWorkbenchScopePruning();
  const visible = useDesktopLayout((s) => s.rightPanelVisible);
  return visible ? <RightPanelPane /> : null;
}

/** Empty state for a scope with no tabs: offers the first Browser tab. */
function EmptyWorkbench({ scope }: { scope: ActiveWorkbenchScope }) {
  const scopeRef = scopeRefOf(scope);
  return (
    <div
      data-testid="right-panel-empty"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center"
    >
      <Layers aria-hidden="true" className="size-6 text-muted-foreground/60" />
      <h2 className="text-sm font-medium text-foreground">{rightPanelConfig.copy.emptyTitle}</h2>
      <p className="max-w-60 text-xs text-muted-foreground">
        {rightPanelConfig.copy.emptyDescription}
      </p>
      <button
        type="button"
        disabled={!scopeRef}
        onClick={() => {
          if (scopeRef) openWorkbenchContent(scopeRef, { kind: "browser", url: "" });
        }}
        className="rounded-md border border-border/60 bg-background px-3 py-1 text-xs text-foreground outline-none transition-colors duration-150 hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40"
      >
        {rightPanelConfig.copy.openNewTab}
      </button>
    </div>
  );
}

function RightPanelPane() {
  const rightPanelWidth = useDesktopLayout((s) => s.rightPanelWidth);
  const sidebarVisible = useDesktopLayout((s) => s.sidebarVisible);
  const sidebarWidth = useDesktopLayout((s) => s.sidebarWidth);
  const narrowPriority = useDesktopLayout((s) => s.narrowPriority);
  const windowWidth = useViewportWidth();

  const { scope, pinned } = useDisplayedWorkbenchScope();
  const scopeKey = scopeKeyOf(scope);
  // The pane's destination scope, passed explicitly to the surface so it
  // stays pinned while the displayed page browses another project's URL.
  const scopeRef = scopeRefOf(scope);
  const bucket = useRightPanelStore((s) => (scopeKey ? s.scopes[scopeKey] : undefined));
  const activeTab = bucket
    ? (bucket.tabs.find((tab) => tab.id === bucket.activeTabId) ?? bucket.tabs[0])
    : undefined;

  const layout = resolveRightPanelLayout({
    windowWidth,
    sidebarVisible,
    sidebarWidth,
    rightPanelWidth,
    narrowPriority,
  });

  // The float width is measured geometry, not a design token: the window (not
  // the stored preference) bounds the pane. Override the shared CSS variable
  // locally instead of introducing a second width source.
  const widthStyle = { "--right-panel-width": `${layout.width}px` } as CSSProperties;

  // Narrow window and the navigator holds the priority: the workbench yields
  // until the user brings it back. Transient by design - neither preference is
  // touched.
  if (layout.suppressWorkbench) return null;

  const surface =
    activeTab?.kind === "browser" ? (
      <BrowserSurface tab={activeTab} scopeRef={scopeRef} />
    ) : activeTab?.kind === "artifact" ? (
      <ArtifactSurface tab={activeTab} scopeRef={scopeRef} />
    ) : (
      <EmptyWorkbench scope={scope} />
    );

  // APG Tabs: the active content is the tabpanel the tab strip controls. The
  // empty state has no tab to label it, so it stays a plain region.
  const tabPanelProps = activeTab
    ? {
        role: "tabpanel" as const,
        id: RIGHT_PANEL_TABPANEL_ID,
        "aria-labelledby": rightPanelTabDomId(activeTab.id),
      }
    : {};

  return (
    <aside
      data-testid="right-panel"
      data-floating={layout.floating ? "true" : undefined}
      aria-label={rightPanelConfig.copy.title}
      style={widthStyle}
      className={cn(
        "flex h-full min-h-0 w-[var(--right-panel-width)] flex-col border-l border-border/60 bg-sidebar text-sidebar-foreground",
        layout.floating ? "absolute inset-y-0 right-0 z-30 shadow-lg" : "relative shrink-0",
      )}
    >
      <RightPanelResizeHandle />
      <RightPanelChrome scope={scope} pinned={pinned} />
      <div className="flex min-h-0 flex-1 flex-col" {...tabPanelProps}>
        {surface}
      </div>
    </aside>
  );
}
