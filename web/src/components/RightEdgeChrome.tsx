import { PanelBottom, PanelRight } from "lucide-react";
import { useDesktopLayout } from "../features/desktop/state/desktopLayout";
import { rightPanelConfig } from "../features/right-panel/config";
import { cn } from "../lib/utils";

/**
 * Top-right window-bar cluster: the workbench and status-bar toggles.
 * Rendered in BOTH the browser and the Tauri desktop; only its leading
 * `data-tauri-drag-region` is meaningful inside Tauri. (Settings lives behind
 * the rail's single gear now - no second gear here.)
 *
 * Sits in the bar's right group, whose width is `--right-chrome-reserve`
 * (`RIGHT_CHROME_CLUSTER` + the caption strip in Tauri) - see
 * `lib/window-chrome.ts`.
 *
 * The workbench toggle is the always-mounted way back to a collapsed panel:
 * the panel's own collapse button disappears with it.
 */
export function RightEdgeChrome() {
  const statusBarVisible = useDesktopLayout((s) => s.statusBarVisible);
  const toggleStatusBar = useDesktopLayout((s) => s.toggleStatusBar);
  const rightPanelVisible = useDesktopLayout((s) => s.rightPanelVisible);
  const toggleRightPanel = useDesktopLayout((s) => s.toggleRightPanel);

  return (
    <div className="flex h-full items-center pr-3">
      {/* Empty head is a window-drag region; buttons stay flush right. */}
      <div data-tauri-drag-region className="h-full min-w-0 flex-1" />
      {/* The button group owns the gap, so the cluster's fixed width is exactly
          two buttons + one gap + pr-3 (see RIGHT_CHROME_CLUSTER). */}
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={toggleRightPanel}
          title={`${rightPanelConfig.copy.toggle} (${rightPanelConfig.copy.shortcut})`}
          aria-label={rightPanelConfig.copy.toggle}
          aria-pressed={rightPanelVisible}
          aria-keyshortcuts="Control+Shift+B Meta+Shift+B"
          className={cn(
            "rounded p-1 transition-colors hover:bg-muted",
            rightPanelVisible ? "text-foreground" : "text-muted-foreground",
          )}
        >
          <PanelRight className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={toggleStatusBar}
          title="Toggle status bar"
          aria-pressed={statusBarVisible}
          className={cn(
            "rounded p-1 transition-colors hover:bg-muted",
            statusBarVisible ? "text-foreground" : "text-muted-foreground",
          )}
        >
          <PanelBottom className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
