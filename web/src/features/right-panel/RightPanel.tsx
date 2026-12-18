import type { CSSProperties } from "react";
import { cn } from "../../lib/utils";
import { rightPanelConfig } from "./config";
import { useDesktopLayout } from "../desktop/state/desktopLayout";
import { resolveRightPanelLayout } from "./layout";
import { useViewportWidth } from "./useViewportWidth";
import { RightPanelChrome } from "./components/RightPanelChrome";
import { RightPanelResizeHandle } from "./components/RightPanelResizeHandle";
import { PreviewSurface } from "./components/PreviewSurface";
import { BrowserSurface } from "./components/BrowserSurface";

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
  const visible = useDesktopLayout((s) => s.rightPanelVisible);
  return visible ? <RightPanelPane /> : null;
}

function RightPanelPane() {
  const rightPanelWidth = useDesktopLayout((s) => s.rightPanelWidth);
  const rightPanelTab = useDesktopLayout((s) => s.rightPanelTab);
  const sidebarVisible = useDesktopLayout((s) => s.sidebarVisible);
  const sidebarWidth = useDesktopLayout((s) => s.sidebarWidth);
  const narrowPriority = useDesktopLayout((s) => s.narrowPriority);
  const windowWidth = useViewportWidth();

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
      <RightPanelChrome />
      <div className="flex min-h-0 flex-1 flex-col">
        {rightPanelTab === "preview" ? <PreviewSurface /> : <BrowserSurface />}
      </div>
    </aside>
  );
}
