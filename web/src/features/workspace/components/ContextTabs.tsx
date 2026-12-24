/**
 * Top workspace-context strip (project names + one `Chats` entry).
 *
 * TOP level of the dual-level tab architecture: it switches the whole
 * workspace context. The LOWER level stays Dockview's own group tab bars (chat
 * threads and docked tools). It is window chrome, not a Dockview group.
 *
 * Navigation model (one authority):
 * - open chats come from `visibleTabs` (shared membership + local draft +
 *   detached active) - never from a capped conversation list;
 * - each open ref's scope comes from `conversationMeta` (bounded, deduped,
 *   mutation-aware `probeConversation`);
 * - the displayed context is DERIVED from the active conversation when its row
 *   is known, else from the window-local `contextTabsStore` (explicit click /
 *   remembered selection). Selection is never written to shared preferences.
 *
 * `ContextTabsView` is presentational; `ContextTabs` wires stores + router.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { Folder, MessageSquare, Plus, RefreshCw, X } from "lucide-react";
import { contextTabsConfig } from "../../../config/contextTabs";
import { ROUTES } from "../../../config/navigation";
import { cn } from "../../../lib/utils";
import { useFoldersStore } from "../../folders/state/foldersStore";
import { usePreferencesStore } from "../../preferences/state/preferencesStore";
import {
  NEW_DRAFT_TAB_ID,
  parseTabKey,
  threadUrl,
  useChatTabsStore,
  visibleTabs,
} from "../../chat/state/chatTabs";
import { useContextTabsStore } from "../state/contextTabsStore";
import { useOpenChatProbes } from "../state/useOpenChatProbes";
import { resolveChatsTarget, resolveProjectTarget } from "../contextTargetResolution";
import {
  CHATS_CONTEXT,
  contextForConversation,
  deriveDisplayedContext,
  folderIdOfContext,
  projectContext,
} from "../state/workspaceContext";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../../components/ui/dropdown-menu";

const { copy } = contextTabsConfig;

// Pure resolution lives in ../contextTargetResolution (unit-tested).

// ── Presentation ─────────────────────────────────────────────────────────

export interface ContextProject {
  id: string;
  label: string;
}

export function ContextTabsView({
  projects,
  dismissedProjects,
  selectedFolderId,
  pendingProjectId,
  folderError,
  metadataError,
  onSelectProject,
  onSelectChats,
  onCloseProject,
  onReopenProject,
  onRetryFolders,
  onRetryMetadata,
}: {
  projects: readonly ContextProject[];
  dismissedProjects: readonly ContextProject[];
  selectedFolderId: string | null;
  pendingProjectId: string | null;
  folderError: boolean;
  metadataError: boolean;
  onSelectProject: (folderId: string) => void;
  onSelectChats: () => void;
  onCloseProject: (folderId: string) => void;
  onReopenProject: (folderId: string) => void;
  onRetryFolders: () => void;
  onRetryMetadata: () => void;
}) {
  return (
    <div
      role="tablist"
      aria-label={copy.stripLabel}
      data-testid="context-tabs"
      className="flex h-full min-w-0 shrink items-center gap-0.5 overflow-x-auto px-1"
    >
      <ContextTab
        active={selectedFolderId === null}
        icon={<MessageSquare className="size-3.5" />}
        label={copy.chats}
        title={copy.chatsTitle}
        onClick={onSelectChats}
      />
      {projects.map((project) => (
        <ContextTab
          key={project.id}
          active={selectedFolderId === project.id}
          pending={pendingProjectId === project.id}
          icon={<Folder className="size-3.5" />}
          label={project.label}
          title={copy.projectTitle(project.label)}
          onClick={() => onSelectProject(project.id)}
          onClose={() => onCloseProject(project.id)}
          closeLabel={copy.closeProject(project.label)}
        />
      ))}
      {folderError && (
        <button
          type="button"
          onClick={onRetryFolders}
          className="flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-xs text-destructive outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <RefreshCw aria-hidden="true" className="size-3.5" />
          {copy.retryProjects}
        </button>
      )}
      {metadataError && (
        // A failed chat-metadata probe is retryable and visible: the context
        // strip is the surface that depends on it.
        <button
          type="button"
          onClick={onRetryMetadata}
          className="flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
        >
          <RefreshCw aria-hidden="true" className="size-3.5" />
          {copy.retryMetadata}
        </button>
      )}
      {dismissedProjects.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={copy.reopenProjectTab}
              className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-[var(--sidebar-row-hover-soft)] hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
            >
              <Plus aria-hidden="true" className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {dismissedProjects.map((project) => (
              <DropdownMenuItem key={project.id} onSelect={() => onReopenProject(project.id)}>
                {project.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

function ContextTab({
  active,
  pending = false,
  icon,
  label,
  title,
  onClick,
  onClose,
  closeLabel,
}: {
  active: boolean;
  pending?: boolean;
  icon: ReactNode;
  label: string;
  title: string;
  onClick: () => void;
  onClose?: () => void;
  closeLabel?: string;
}) {
  return (
    <div
      className={cn(
        "group flex h-6 max-w-[9rem] shrink-0 items-center rounded transition-colors",
        active
          ? "bg-[var(--sidebar-row-active)] text-foreground"
          : "text-muted-foreground hover:bg-[var(--sidebar-row-hover-soft)] hover:text-foreground",
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={active}
        aria-busy={pending || undefined}
        data-pending={pending ? "true" : undefined}
        title={title}
        onClick={onClick}
        className="flex h-full min-w-0 items-center gap-1 rounded px-1.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <span aria-hidden="true" className="shrink-0">
          {pending ? <RefreshCw className="size-3.5 animate-spin" /> : icon}
        </span>
        <span className="truncate">{label}</span>
      </button>
      {onClose && (
        <button
          type="button"
          aria-label={closeLabel}
          title={closeLabel}
          onClick={onClose}
          className={cn(
            "mr-0.5 flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-[var(--sidebar-row-hover-soft)] hover:text-foreground focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-ring",
            // The active tab's close is always visible; inactive tabs reveal it
            // on hover/focus so the strip stays quiet.
            active ? "opacity-100" : "opacity-0 group-hover:opacity-100",
          )}
        >
          <X aria-hidden="true" className="size-3" />
        </button>
      )}
    </div>
  );
}

// ── Container ────────────────────────────────────────────────────────────

export function ContextTabs() {
  const navigate = useNavigate();
  const location = useLocation();
  const folders = useFoldersStore((s) => s.folders);
  const foldersLoaded = useFoldersStore((s) => s.foldersLoaded);
  const ensureFoldersLoaded = useFoldersStore((s) => s.ensureFoldersLoaded);
  const [folderError, setFolderError] = useState(false);
  const pendingContextId = useContextTabsStore((s) => s.pendingContextId);
  const setPendingContext = useContextTabsStore((s) => s.setPendingContext);
  const localActiveKey = useChatTabsStore((s) => s.localActiveKey);
  const hasLocalDraft = useChatTabsStore((s) => s.hasLocalDraft);
  const detachedRefs = useChatTabsStore((s) => s.detachedRefs);
  const sharedTabs = usePreferencesStore((s) => s.snapshot?.sharedTabs);
  const activeContextId = useContextTabsStore((s) => s.activeContextId);
  const setActiveContext = useContextTabsStore((s) => s.setActiveContext);
  const rememberChat = useContextTabsStore((s) => s.rememberChat);
  const dismissedContextIds = useContextTabsStore((s) => s.dismissedContextIds);
  const lastChatByContext = useContextTabsStore((s) => s.lastChatByContext);
  const dismissContext = useContextTabsStore((s) => s.dismissContext);
  const reopenContext = useContextTabsStore((s) => s.reopenContext);
  const openContext = useContextTabsStore((s) => s.openContext);

  const loadFolders = () => {
    ensureFoldersLoaded()
      .then(() => setFolderError(false))
      .catch(() => setFolderError(true));
  };
  useEffect(loadFolders, [ensureFoldersLoaded]);

  const openTabs = useMemo(
    () =>
      visibleTabs({
        localActiveKey,
        hasLocalDraft,
        detachedRefs,
        sharedTabs: sharedTabs ?? [],
      }),
    [localActiveKey, hasLocalDraft, detachedRefs, sharedTabs],
  );
  const openRefs = useMemo(
    () => openTabs.filter((tab) => tab.ref !== NEW_DRAFT_TAB_ID).map((tab) => tab.ref),
    [openTabs],
  );

  // Metadata for exactly the open refs (bounded cache, in-flight dedupe).
  const { probes, failedRefs, retry: retryMetadata } = useOpenChatProbes(openRefs);

  const activeRef = useMemo(() => {
    const parsed = localActiveKey ? parseTabKey(localActiveKey) : null;
    return parsed && parsed.ref !== NEW_DRAFT_TAB_ID ? parsed.ref : null;
  }, [localActiveKey]);
  const activeProbe = activeRef ? probes[activeRef] : undefined;
  // The active conversation that was current when a pending project click was
  // acknowledged. If the user navigates elsewhere before the probe resolves,
  // the pending selection is cancelled instead of yanking them away later.
  const pendingBaseRef = useRef<string | null>(null);
  // The route the pending click was made from. Leaving it (e.g. opening
  // Settings) cancels the pending selection for the same reason.
  const pendingBasePathRef = useRef<string | null>(null);
  // The discriminator is workspaceMode, never folder-id nullability: a simple
  // chat also carries a hidden per-chat folder id. Unsettled metadata keeps the
  // remembered selection instead of claiming a context. A PENDING click does
  // not change the displayed context either: the previous context stays
  // selected (and owns the right panel) until the target resolves and the
  // navigation happens atomically with the selection change.
  const displayedContextId = deriveDisplayedContext(activeProbe, activeContextId);
  // A window-local dismissal is presentation only: the context keeps its chats,
  // but the strip shows Chats instead of a phantom selected project tab.
  const effectiveContextId = dismissedContextIds.includes(displayedContextId)
    ? CHATS_CONTEXT
    : displayedContextId;

  useEffect(() => {
    if (activeRef && activeProbe?.status === "exists") {
      rememberChat(displayedContextId, activeRef);
    }
  }, [activeRef, activeProbe, displayedContextId, rememberChat]);

  // Opening a chat of a dismissed project (history, sidebar, deep link) is an
  // explicit reopen: the top tab comes back instead of the strip showing a
  // phantom Chats selection while a project conversation is active.
  useEffect(() => {
    if (activeProbe?.status === "exists" && dismissedContextIds.includes(displayedContextId)) {
      reopenContext(displayedContextId);
    }
  }, [activeProbe, displayedContextId, dismissedContextIds, reopenContext]);

  const projectFolders = useMemo(
    () => folders.filter((folder) => folder.kind !== "chat"),
    [folders],
  );
  const dismissed = useMemo(
    () =>
      projectFolders.filter((folder) => dismissedContextIds.includes(projectContext(folder.id))),
    [projectFolders, dismissedContextIds],
  );
  const visible = useMemo(
    () =>
      projectFolders.filter((folder) => !dismissedContextIds.includes(projectContext(folder.id))),
    [projectFolders, dismissedContextIds],
  );
  const toProject = (folder: {
    id: string;
    alias?: string | null;
    name: string;
  }): ContextProject => ({
    id: folder.id,
    label: folder.alias || folder.name,
  });

  /**
   * Select a real chat and navigate to it. The local selection is written
   * BEFORE the route changes: otherwise the still-active previous conversation
   * would derive the previous context during the navigation gap and undo the
   * click (the strip would show the old context on the new route).
   */
  const activateChat = useCallback(
    (chat: { id: string; engine?: "direct" | "opencode" }) => {
      if (chat.engine === "opencode") useChatTabsStore.getState().presentAgent(chat.id);
      else useChatTabsStore.getState().presentChat(chat.id);
      navigate(threadUrl(chat.id, chat.engine));
    },
    [navigate],
  );

  /** Select the displayed context's draft (creating it there) and navigate. */
  const activateDraft = useCallback(() => {
    useChatTabsStore.getState().openNewDraft();
    navigate(ROUTES.CHAT_NEW);
  }, [navigate]);

  /**
   * Leave the current conversation for the Chats context.
   *
   * ALWAYS switches: the remembered standalone chat (or the active standalone
   * chat) is selected only when its row is CONFIRMED standalone; otherwise a
   * standalone draft is started. A pending/unknown metadata probe never leaves
   * the window on a project conversation with no selected context - that was
   * the hole on the active-project-close path.
   */
  const switchToChats = () => {
    setPendingContext(null);
    setActiveContext(CHATS_CONTEXT);
    // The remembered standalone comes FIRST: it is where the user last was in
    // the Chats context. Only a CONFIRMED row is navigated to.
    const remembered = lastChatByContext[CHATS_CONTEXT];
    if (remembered && openRefs.includes(remembered)) {
      const probe = probes[remembered];
      if (probe?.status === "exists" && probe.data.workspaceMode !== "project") {
        activateChat({ id: remembered, engine: probe.data.engine });
        return;
      }
    }
    const target = resolveChatsTarget(activeRef, openRefs, probes);
    if (target.status === "resolved" && target.chat) {
      activateChat(target.chat);
      return;
    }
    activateDraft();
  };

  const selectProject = (folderId: string) => {
    const contextKey = projectContext(folderId);
    openContext(contextKey);
    // Restore the remembered chat only if it is still open and still belongs.
    const remembered = lastChatByContext[contextKey];
    if (remembered && openRefs.includes(remembered)) {
      const probe = probes[remembered];
      if (
        probe?.status === "exists" &&
        probe.data.workspaceMode === "project" &&
        probe.data.workspaceFolderId === folderId
      ) {
        setPendingContext(null);
        setActiveContext(contextKey);
        activateChat({ id: remembered, engine: probe.data.engine });
        return;
      }
    }
    const target = resolveProjectTarget(folderId, openRefs, probes);
    if (target.status === "pending") {
      // Never a silent no-op, and never a split-brain: the clicked tab shows
      // busy, but the PREVIOUS context stays selected (and keeps owning the
      // right panel) until the target resolves. Selection and navigation
      // then happen together in the resolution effect.
      pendingBaseRef.current = activeRef;
      pendingBasePathRef.current = location.pathname;
      setPendingContext(contextKey);
      return;
    }
    setPendingContext(null);
    setActiveContext(contextKey);
    if (target.chat) {
      activateChat(target.chat);
      return;
    }
    // No open chat: start this project's draft (context-local ownership; the
    // selection is window-local and never written to shared preferences).
    activateDraft();
  };

  // Complete a pending project selection once its metadata resolves. Bounded by
  // the probe itself (one request per open chat, cached), and cancelled if the
  // user navigates elsewhere or dismisses the tab meanwhile. Selection and
  // navigation happen atomically here - never before the target is confirmed.
  useEffect(() => {
    if (!pendingContextId) return;
    if (activeRef !== pendingBaseRef.current) {
      // The user moved on (sidebar/history/keyboard) while the probe was in
      // flight: cancel instead of yanking them to the pending project later.
      setPendingContext(null);
      return;
    }
    if (location.pathname !== pendingBasePathRef.current) {
      // The user left the route the click was made from (e.g. opened
      // Settings): cancel instead of navigating them away from it later.
      setPendingContext(null);
      return;
    }
    if (dismissedContextIds.includes(pendingContextId)) {
      setPendingContext(null);
      return;
    }
    const folderId = folderIdOfContext(pendingContextId);
    if (!folderId) {
      setPendingContext(null);
      return;
    }
    const target = resolveProjectTarget(folderId, openRefs, probes);
    if (target.status === "pending") return;
    setPendingContext(null);
    setActiveContext(pendingContextId);
    if (target.chat) activateChat(target.chat);
    else activateDraft();
  }, [
    pendingContextId,
    activeRef,
    location.pathname,
    dismissedContextIds,
    openRefs,
    probes,
    activateChat,
    activateDraft,
    setPendingContext,
    setActiveContext,
  ]);

  const selectChats = () => {
    openContext(CHATS_CONTEXT);
    switchToChats();
  };

  /**
   * Closing the ACTIVE project tab must switch the workspace context, not only
   * the strip's highlight. The project's chats stay open (parked) in their own
   * context layout; the window moves to the Chats context - a confirmed
   * standalone chat when one is known, else a standalone draft.
   */
  const closeProject = (folderId: string) => {
    const contextKey = projectContext(folderId);
    // The tab can be dismissed while the project conversation is active even
    // when the strip already shows Chats (dismissed fallback), so ownership is
    // decided from the active chat's own row, not only the strip highlight.
    const activeChatContext =
      activeProbe?.status === "exists" ? contextForConversation(activeProbe.data) : undefined;
    const wasDisplayed = displayedContextId === contextKey || activeChatContext === contextKey;
    dismissContext(contextKey);
    if (wasDisplayed) switchToChats();
  };

  return (
    <ContextTabsView
      projects={foldersLoaded ? visible.map(toProject) : []}
      dismissedProjects={foldersLoaded ? dismissed.map(toProject) : []}
      selectedFolderId={effectiveContextId ? folderIdOfContext(effectiveContextId) : null}
      pendingProjectId={pendingContextId ? folderIdOfContext(pendingContextId) : null}
      folderError={folderError}
      metadataError={failedRefs.length > 0}
      onSelectProject={selectProject}
      onSelectChats={selectChats}
      onCloseProject={closeProject}
      onReopenProject={(folderId) => reopenContext(projectContext(folderId))}
      onRetryFolders={loadFolders}
      onRetryMetadata={retryMetadata}
    />
  );
}
