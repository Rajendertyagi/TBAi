import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useLocation, useNavigate } from "react-router";
import { Download, Plus } from "lucide-react";
import { sidebarConfig, SIDEBAR_SECTION_IDS, type SidebarSectionId } from "../config/sidebar";
import { ROUTES } from "../config/navigation";
import { useDesktopLayout } from "../features/desktop/state/desktopLayout";
import { useThreadListQuerySync } from "../features/sidebar/hooks/useThreadListQuerySync";
import { SidebarHeader } from "../features/sidebar/components/SidebarHeader";
import { SidebarNavButton } from "../features/sidebar/components/SidebarNavButton";
import { ThreadNavigator } from "../features/sidebar/components/ThreadNavigator";
import { NewProjectChatDialog } from "./NewProjectChatDialog";
import { OpenCodeImportDialog } from "../features/opencode/OpenCodeImportDialog";
import { WorkspaceFolderDialog } from "../features/folders/WorkspaceFolderDialog";
import {
  shouldNavigateToThread,
  threadUrl,
  useChatTabsStore,
} from "../features/chat/state/chatTabs";

/**
 * Conversation sidebar (codeg `layout/sidebar` parity): fixed `h-10` header
 * (locate / expand-all / view-options), one fixed `New Chat` pill, then the
 * project-grouped thread list (`ThreadNavigator`). Search lives in the top-left
 * chrome overlay (`LeftEdgeChrome`), never here — the sidebar unmounts on
 * collapse.
 *
 * The list is grouped by project: Folders -> that folder's project chats,
 * Chats -> non-folder chats (`workspaceMode: "simple"`). The sections are scoped
 * server-side and do not overlap, so every conversation appears exactly once.
 */
export function Sidebar() {
  const copy = sidebarConfig.copy;
  const navigate = useNavigate();
  const location = useLocation();
  const [addFolderOpen, setAddFolderOpen] = useState(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [importOpenCodeOpen, setImportOpenCodeOpen] = useState(false);

  // Clicking the already-shown conversation must not push an identical
  // history entry; every other open navigates (the route view owns tab
  // opening — the sidebar never creates rows).
  const openThread = useCallback(
    (remoteId: string, engine?: string | null) => {
      // Explicit user open: add to shared workspace (idempotent) then navigate.
      const kind = engine === "opencode" ? "agent" : "chat";
      void useChatTabsStore
        .getState()
        .requestSharedOpen(remoteId, kind)
        .catch(() => {});
      if (shouldNavigateToThread(location.pathname, remoteId, engine)) {
        navigate(threadUrl(remoteId, engine));
      }
    },
    [navigate, location.pathname],
  );
  useThreadListQuerySync();

  const order = useDesktopLayout((s) => s.sectionOrder);
  const sectionCollapsed = useDesktopLayout((s) => s.sectionCollapsed);
  const setSectionCollapsed = useDesktopLayout((s) => s.setSectionCollapsed);
  const setAllSectionsCollapsed = useDesktopLayout((s) => s.setAllSectionsCollapsed);
  const listRef = useRef<HTMLDivElement | null>(null);

  // Drop ids retired after a user persisted their order (e.g. the former
  // `archived` section, now a rail surface, and the former `recent` section,
  // dropped when every list became scoped) so a stale entry can never render
  // an empty unknown section.
  const visibleSections = order.filter((id): id is SidebarSectionId =>
    (SIDEBAR_SECTION_IDS as readonly string[]).includes(id),
  );
  const allExpanded = visibleSections.every((id) => !sectionCollapsed[id]);

  return (
    <div className="relative flex w-[var(--sidebar-width,224px)] flex-col border-r border-sidebar-border glass-surface text-sidebar-foreground select-none">
      <SidebarHeader
        listRef={listRef}
        allExpanded={allExpanded}
        onToggleExpandAll={() => setAllSectionsCollapsed(allExpanded)}
      />

      {/* Fixed actions above the scrollable list — never scroll away. */}
      <div className="flex shrink-0 flex-col gap-0.5 px-1.5 pt-1.5">
        <SidebarNavButton
          onClick={() => navigate(ROUTES.CHAT_NEW)}
          aria-keyshortcuts="Control+T Meta+T"
        >
          <Plus aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-left">{copy.newChat}</span>
          {/* Hover-revealed hint, like the search box and the page menu. The key
              is actually bound (ChromeShortcuts → Ctrl/Cmd+T), so it is claimed
              to assistive tech as well as shown. */}
          <span
            aria-hidden="true"
            className="shrink-0 text-2xs tabular-nums text-muted-foreground/70 opacity-0 transition-opacity duration-150 group-hover:opacity-100"
          >
            {copy.shortcuts.newChat}
          </span>
        </SidebarNavButton>

        <SidebarNavButton
          onClick={() => setImportOpenCodeOpen(true)}
          title="Import an existing OpenCode session"
        >
          <Download aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-left">Import from OpenCode</span>
        </SidebarNavButton>
      </div>

      <WorkspaceFolderDialog open={addFolderOpen} onOpenChange={setAddFolderOpen} />
      <NewProjectChatDialog open={newProjectOpen} onOpenChange={setNewProjectOpen} />
      <OpenCodeImportDialog open={importOpenCodeOpen} onOpenChange={setImportOpenCodeOpen} />

      <ThreadNavigator
        listRef={listRef}
        sections={visibleSections}
        sectionCollapsed={sectionCollapsed}
        onSectionCollapsedChange={setSectionCollapsed}
        onOpenThread={openThread}
        onNewProjectChat={() => setNewProjectOpen(true)}
        onAddFolder={() => setAddFolderOpen(true)}
        onNewChat={() => navigate(ROUTES.CHAT_NEW)}
        onImportOpenCode={() => setImportOpenCodeOpen(true)}
      />

      <SidebarResizeHandle />
    </div>
  );
}

function SidebarResizeHandle() {
  const setSidebarWidth = useDesktopLayout((s) => s.setSidebarWidth);
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = useDesktopLayout.getState().sidebarWidth;
    const onMove = (ev: PointerEvent) => {
      setSidebarWidth(startW + (ev.clientX - startX));
    };
    const onUp = (ev: PointerEvent) => {
      try {
        handle.releasePointerCapture(ev.pointerId);
      } catch {
        // pointer may have already been released
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      onPointerDown={onPointerDown}
      className="absolute right-0 top-0 z-20 h-full w-1 cursor-col-resize select-none hover:bg-primary/30"
    />
  );
}
