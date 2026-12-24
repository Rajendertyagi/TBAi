import { useEffect, useRef } from "react";
import { PanelLeft, Search, X } from "lucide-react";
import { TooltipIconButton } from "./assistant-ui/elements/tooltip-icon-button";
import { Input } from "./ui/input";
import { isPlainEscape } from "../lib/ime";
import { sidebarConfig } from "../config/sidebar";
import { historyConfig } from "../config/history";
import { useDesktopLayout } from "../features/desktop/state/desktopLayout";
import { resolveRightPanelLayout } from "../features/right-panel/layout";
import { useViewportWidth } from "../features/right-panel/useViewportWidth";

/**
 * Top-LEFT floating corner cluster (mirrors codeg's `LeftEdgeChrome`): the
 * sidebar toggle + conversation search. Rendered in BOTH the browser and the
 * Tauri desktop; the empty tail is a window-drag region (Tauri only).
 *
 * Search lives here — not in the sidebar — precisely because this overlay
 * never unmounts: the sidebar does, which used to leave `Ctrl/⌘K` as the only
 * path to search while collapsed. Opening search also opens the sidebar so
 * the filtered list is visible. Widths come from `--left-chrome-width`
 * (`lib/chrome-vars.ts`); no literals live here.
 */
export function LeftEdgeChrome() {
  const copy = sidebarConfig.copy;
  const sidebarVisible = useDesktopLayout((s) => s.sidebarVisible);
  const toggleSidebar = useDesktopLayout((s) => s.toggleSidebar);
  const setSidebar = useDesktopLayout((s) => s.setSidebar);
  const rightPanelVisible = useDesktopLayout((s) => s.rightPanelVisible);
  const sidebarWidth = useDesktopLayout((s) => s.sidebarWidth);
  const rightPanelWidth = useDesktopLayout((s) => s.rightPanelWidth);
  const narrowPriority = useDesktopLayout((s) => s.narrowPriority);
  const windowWidth = useViewportWidth();
  const searchOpen = useDesktopLayout((s) => s.searchOpen);
  const searchInput = useDesktopLayout((s) => s.searchInput);
  const searchFocusRequest = useDesktopLayout((s) => s.searchFocusRequest);
  const setSearchInput = useDesktopLayout((s) => s.setSearchInput);
  const setSearchQuery = useDesktopLayout((s) => s.setSearchQuery);
  const setSearchOpen = useDesktopLayout((s) => s.setSearchOpen);
  const requestSearchFocus = useDesktopLayout((s) => s.requestSearchFocus);
  const inputRef = useRef<HTMLInputElement>(null);

  const openSearch = () => {
    setSidebar(true);
    setSearchOpen(true);
    requestSearchFocus();
  };

  const closeSearch = () => {
    setSearchOpen(false);
    setSearchQuery("");
  };

  // EFFECTIVE, not just preferred: a floating workbench with the narrow
  // priority transiently takes the navigator's column, so the sidebar is not
  // on screen even while `sidebarVisible` is true. The same pure resolver the
  // shell uses decides it; the toggle must not claim a hidden sidebar.
  const sidebarShown =
    sidebarVisible &&
    !(
      rightPanelVisible &&
      resolveRightPanelLayout({
        windowWidth,
        sidebarVisible,
        sidebarWidth,
        rightPanelWidth,
        narrowPriority,
      }).collapseSidebar
    );

  // Focus the input on open / shortcut request (the overlay re-renders, so
  // autoFocus alone is not enough for repeat shortcut presses).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `searchFocusRequest` is not read in the body on purpose - it is the re-trigger. It is a request counter that increments on every shortcut press, and this effect exists to re-focus the input on each one, so removing it as "unused" would silently break repeat shortcut presses.
  useEffect(() => {
    if (searchOpen) inputRef.current?.focus();
  }, [searchOpen, searchFocusRequest]);

  // Global conversation-search shortcut (Ctrl/⌘K). Ignored while typing in an
  // editable element so composer/input shortcuts keep working.
  // biome-ignore lint/correctness/useExhaustiveDependencies: global keydown listener, registered once on mount. The callback closes over state that is read at event time, not capture time; depending on it would tear the listener down and re-add it mid-interaction on every render.
  useEffect(() => {
    if (!historyConfig.searchEnabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "k") return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      openSearch();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="flex h-full w-full items-center gap-1 pl-3">
      <TooltipIconButton
        tooltip={sidebarShown ? copy.hideSidebar : copy.showSidebar}
        side="bottom"
        onClick={toggleSidebar}
        aria-pressed={sidebarShown}
        aria-keyshortcuts="Control+B Meta+B"
        data-testid="sidebar-toggle"
      >
        <PanelLeft className="size-3.5" />
      </TooltipIconButton>
      {historyConfig.searchEnabled &&
        (searchOpen ? (
          <>
            <Input
              ref={inputRef}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => {
                // `isPlainEscape`: Escape cancels an IME candidate before it
                // reaches the app, so a bare check would close the search box
                // while the reader was still typing into it.
                if (isPlainEscape(e)) closeSearch();
              }}
              placeholder={copy.searchPlaceholder}
              aria-label={copy.searchLabel}
              className="h-6 min-w-0 flex-1 border-transparent bg-transparent px-1.5 text-xs shadow-none focus-visible:border-ring"
            />
            <TooltipIconButton tooltip={copy.clearSearch} side="bottom" onClick={closeSearch}>
              <X className="size-3.5" />
            </TooltipIconButton>
          </>
        ) : (
          <TooltipIconButton
            tooltip={`${copy.searchLabel} (${copy.searchShortcutHint})`}
            side="bottom"
            onClick={openSearch}
            aria-label={copy.searchLabel}
          >
            <Search className="size-3.5" />
          </TooltipIconButton>
        ))}
      {/* Empty tail is a window-drag region (Tauri only). */}
      <div data-tauri-drag-region className="h-full min-w-0 flex-1" />
    </div>
  );
}
