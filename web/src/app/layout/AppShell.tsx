import { useCallback, useEffect, useRef } from "react";
import { Outlet, useLocation } from "react-router";
import { usePreferencesStore } from "../../features/preferences/state/preferencesStore";
import { usePreferencesSync } from "../../features/preferences/state/usePreferencesSync";
import { Sidebar } from "../../components/Sidebar";
import { StatusBar } from "../../components/StatusBar";
import { ActivityBar } from "../../components/ActivityBar";
import { ContextTabs } from "../../features/workspace/components/ContextTabs";
import { LeftEdgeChrome } from "../../components/LeftEdgeChrome";
import { CommandPalette } from "../../components/CommandPalette";
import { RightEdgeChrome } from "../../components/RightEdgeChrome";
import { WindowControls } from "../../components/WindowControls";
import { ChromeShortcuts } from "../../components/ChromeShortcuts";
import { ZoomController } from "../../components/ZoomController";
import { PageContextMenu } from "../../components/PageContextMenu";
import { RouteObserver } from "../RouteObserver";
import { isTauri } from "../../lib/platform";
import { syncChromeVars } from "../../lib/chrome-vars";
import { startWindowLease } from "../../lib/window-id";
import { pruneStaleWindowLayoutRecords } from "../../features/workspace/state/layoutPersistence";
import { chatColumnWidth } from "../../config/chat";
import { useDesktopLayout } from "../../features/desktop/state/desktopLayout";
import { RightPanel } from "../../features/right-panel/RightPanel";
import { TerminalPlaceholder } from "../../features/workspace/components/TerminalPlaceholder";
import { resolveRightPanelLayout } from "../../features/right-panel/layout";
import { useViewportWidth } from "../../features/right-panel/useViewportWidth";
import { useRightPanelShortcut } from "../../features/right-panel/state/useRightPanelShortcut";
import { useAvailabilityStore } from "../../features/availability/availabilityStore";
import { registerAvailabilityRecovery } from "../../features/availability/recovery";
import { registerTabReconciliation } from "../../features/chat/state/tabReconciliation";
import { useDraftPickLifecycle } from "../../features/chat/state/useDraftPickLifecycle";
import { useChatTabsStore, parseTabKey } from "../../features/chat/state/chatTabs";
import { WorkspaceContexts } from "../../features/workspace/components/WorkspaceContexts";
import type { DockviewWorkspaceHandle } from "../../features/workspace/components/DockviewWorkspace";
import { useWorkspaceFocusSync } from "../../features/workspace/state/useWorkspaceFocusSync";
import {
  isChatSurfacePath,
  routeSurfaceClass,
  workspaceSurfaceClass,
} from "../../features/workspace/routeFocus";

/**
 * Single application shell for BOTH the browser and the Windows desktop.
 *
 * Phase E: AppShell is the persistent composition root. It mounts the
 * multi-context workspace host (`WorkspaceContexts`) as the chat surface layer
 * and keeps it mounted across navigation to settings/scheduler/other pages —
 * only visibility changes, so per-host runtimes, streams, composers and scroll
 * state survive. Each top-level workspace context keeps its own Dockview
 * layout parked inside it. Route pages render as an alternate surface through
 * `<Outlet />`; chat/code route views are thin focus/open triggers with no chat
 * host of their own.
 *
 * The root `AssistantRuntimeProvider` was removed in Phase E (see
 * `docs/workspace-redesign/PROVIDER_AUDIT.md`): every assistant-ui consumer is
 * now host-isolated behind a per-host provider, and the Sidebar reads the
 * HTTP-owned activity projection instead of ambient runtime state.
 *
 * Chrome geometry (sidebar width, overlay reserves, band heights) is published
 * as CSS variables by `syncChromeVars` and consumed via `var(--…)` classes —
 * components never carry inline `style=` reserves.
 */
export function AppShell() {
  // Draft one-shot picks are scoped to the unsent draft by a single store
  // subscription, so every navigation path (strip, keyboard, sidebar, history)
  // discards them on leave. See useDraftPickLifecycle.
  useDraftPickLifecycle();

  const location = useLocation();
  const isChatSurface = isChatSurfacePath(location.pathname);

  const sidebarVisible = useDesktopLayout((s) => s.sidebarVisible);
  const statusBarVisible = useDesktopLayout((s) => s.statusBarVisible);
  const sidebarWidth = useDesktopLayout((s) => s.sidebarWidth);
  const rightPanelVisible = useDesktopLayout((s) => s.rightPanelVisible);
  const rightPanelWidth = useDesktopLayout((s) => s.rightPanelWidth);
  const narrowPriority = useDesktopLayout((s) => s.narrowPriority);
  const chatWidth = useDesktopLayout((s) => s.chatWidth);
  const searchOpen = useDesktopLayout((s) => s.searchOpen);
  const windowWidth = useViewportWidth();

  // The workbench's geometry directive is resolved ONCE per frame by the same
  // pure function RightPanel uses, from the same store values and viewport
  // width - so the two can never disagree. `collapseSidebar` is TRANSIENT: the
  // sidebar gives up its column to a floating workbench for this render only,
  // and the persisted sidebar preference is never written. It is set only when
  // the last user action was opening the workbench (`narrowPriority`), so the
  // two panes never hide each other. A hidden workbench collapses nothing.
  const collapseSidebar =
    rightPanelVisible &&
    resolveRightPanelLayout({
      windowWidth,
      sidebarVisible,
      sidebarWidth,
      rightPanelWidth,
      narrowPriority,
    }).collapseSidebar;

  // Ctrl/Cmd+Shift+B. Lives here, not in RightPanel, because the panel
  // unmounts when hidden and the shortcut must still be able to bring it back.
  useRightPanelShortcut();

  const localActiveKey = useChatTabsStore((s) => s.localActiveKey);
  const sharedTabs = usePreferencesStore((s) => s.snapshot?.sharedTabs);

  // The single URL ↔ focused-panel convergence controller. AppShell owns the
  // imperative handle and shares it with the persistent Dockview instance.
  const dockviewHandleRef = useRef<DockviewWorkspaceHandle | null>(null);
  const { onDockviewActivePanelChange, refocus } = useWorkspaceFocusSync(dockviewHandleRef);

  // The frameless Windows caption strip exists only in the Tauri desktop;
  // the browser reserves just the button cluster.
  const captionStrip = isTauri();

  // Publish chrome geometry as CSS variables (single source of truth = the
  // token layer in `lib/window-chrome.ts` / `config/chat.ts` via
  // `syncChromeVars`).
  useEffect(() => {
    syncChromeVars({
      sidebarWidth,
      rightPanelWidth,
      chatColumnWidth: chatColumnWidth(chatWidth),
      searchOpen,
      captionStrip,
    });
  }, [sidebarWidth, rightPanelWidth, chatWidth, searchOpen, captionStrip]);

  // Keep this window's durable identity lease fresh (and release it on close),
  // then drop layout records that no live window can ever read again. The
  // legacy global layout record is deliberately left untouched (rollback).
  useEffect(() => {
    pruneStaleWindowLayoutRecords();
    return startWindowLease();
  }, []);

  // Global backend availability (Phase 3): exactly one readiness poller for
  // the whole app lifetime, plus the single coordinated recovery listener.
  // Both are idempotent singletons; StrictMode remounts cannot duplicate them.
  // The persisted tab mirror is reconciled here too, because boot is the one
  // moment the client owns the complete reference set and can settle it in a
  // single batch request; its retry rides the same recovery sequence.
  useEffect(() => {
    const unregister = registerAvailabilityRecovery();
    const unregisterTabs = registerTabReconciliation();
    useAvailabilityStore.getState().start();
    return () => {
      unregister();
      unregisterTabs();
      useAvailabilityStore.getState().stop();
    };
  }, []);

  // Authoritative shared workspace preferences (tabs/membership + portable prefs).
  useEffect(() => {
    usePreferencesStore.getState().start();
    return () => usePreferencesStore.getState().stop();
  }, []);

  // Single coordinated sync owner (authoritative snapshot apply + loop suppression).
  usePreferencesSync();

  // Remote shared-membership changes: if the local active conversation was
  // removed from shared tabs by another window, mark it detached locally.
  // Never navigate, never interrupt composer/runtime/focus/IME.
  useEffect(() => {
    if (!sharedTabs || !localActiveKey) return;
    const parsed = parseTabKey(localActiveKey);
    if (!parsed || parsed.kind === "draft" || parsed.ref === "new") return;
    const isMember = sharedTabs.some((t) => t.ref === parsed.ref);
    const tabs = useChatTabsStore.getState();
    if (!isMember) tabs.markDetached(parsed.ref);
    else tabs.clearDetached(parsed.ref);
  }, [sharedTabs, localActiveKey]);

  // Stable callback identity for the Dockview close seam (the adapter falls
  // back to the canonical chatTabs close when no override is supplied).
  const onPanelClose = useCallback((tabKey: string) => {
    useChatTabsStore.getState().close(tabKey);
  }, []);

  return (
    <div className="relative flex h-screen flex-col bg-background text-foreground">
      {/* One full-width window bar above the columns. Every chrome cluster
          lives HERE, in flow, so none of them can overlap <main> or the
          RightPanel header. Widths come from the token layer, as FLOORS: the
          cluster content is rem-based, so it grows with the interface size and
          must never be boxed into a fixed px column (at 24px root the right
          cluster is 96px, not 64px - a fixed column made the page scroll
          sideways). */}
      <div className="flex min-h-0 flex-1 flex-row overflow-hidden">
        <div className="flex h-full min-h-0 shrink-0 items-stretch">
          <ActivityBar />
          {sidebarVisible && !collapseSidebar && <Sidebar />}
        </div>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex h-[var(--title-bar-height)] shrink-0 items-stretch border-b border-border glass-surface">
            <div className="h-full min-w-[var(--left-chrome-width)] shrink-0">
              <LeftEdgeChrome />
            </div>
            <ContextTabs />
            {/* Empty title-bar space: window drag / double-click maximize on
                Windows WebView2. It grows so the right chrome stays flush
                right. Interactive controls never carry the attribute (Tauri v2
                window customization: `data-tauri-drag-region` is
                presence-based). */}
            <div data-tauri-drag-region className="h-full min-w-6 flex-1" />
            <div
              data-testid="title-bar-right"
              className="flex h-full min-w-[var(--right-chrome-reserve)] shrink-0 items-stretch"
            >
              <RightEdgeChrome />
              <WindowControls />
            </div>
          </div>

          <div className="relative flex min-w-0 flex-1 flex-row overflow-hidden">
            <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
              {/* Page-level context menu is its own chrome component; the shell only
              composes it around the routed content. */}
              <PageContextMenu>
                <div className="relative flex min-h-0 flex-1 flex-row">
                  {/* Persistent Dockview layer — mounted once, never unmounted on
                  navigation. It is absolutely positioned at inset-0 so it keeps
                  the parent's full size even while visually hidden; `hidden`
                  (display:none) would collapse Dockview to zero and it could
                  not recover on re-show (audit M2). */}
                  <div
                    className={workspaceSurfaceClass(isChatSurface)}
                    data-testid="workspace-surface"
                    aria-hidden={!isChatSurface}
                  >
                    <WorkspaceContexts
                      handleRef={dockviewHandleRef}
                      onActivePanelChange={onDockviewActivePanelChange}
                      onHandleReady={refocus}
                      onPanelClose={onPanelClose}
                    />
                  </div>
                  {/* Route pages: thin focus triggers for chat/code, real pages for
                  settings/scheduler/etc. Layered above the workspace; on chat
                  surfaces it is empty and pointer-transparent so the workspace
                  stays interactive. */}
                  <div className={routeSurfaceClass(isChatSurface)} data-testid="route-surface">
                    <Outlet />
                  </div>
                </div>
              </PageContextMenu>
              <TerminalPlaceholder />
            </main>
            {/* Hoisted workbench: a sibling of <main>, outside Dockview and the
            virtualized transcript, so chat scrolling never remounts it. */}
            <RightPanel />
          </div>
        </div>
      </div>

      {statusBarVisible && <StatusBar />}
      <CommandPalette />

      {/* Desktop keyboard shortcuts (self-gates on isTauri) */}
      <ChromeShortcuts />
      <ZoomController />
      {/* Route transitions are part of every operation's story — recorded once,
          for both shells, since both render through this component. */}
      <RouteObserver />
    </div>
  );
}
