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
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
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
import type { ConversationProbe } from "../../chat/state/conversationExistence";
import { getConversationMeta } from "../../chat/state/conversationMeta";
import { useWelcomeScopeStore } from "../../chat/state/welcomeScope";
import { useContextTabsStore } from "../state/contextTabsStore";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../../components/ui/dropdown-menu";

const { copy } = contextTabsConfig;

// ── Pure resolution (unit-tested) ─────────────────────────────────────────

export type ProbeMap = Readonly<Record<string, ConversationProbe | undefined>>;

export interface ResolvedChat {
  id: string;
  engine?: "direct" | "opencode";
}

/**
 * Three-valued by design:
 * - `pending`: some open chat's metadata is still loading or failed
 *   (`unknown`) - navigating now could open an unintended draft, so do nothing;
 * - `resolved` with a chat: navigate there;
 * - `resolved` without a chat: confirmed - no open chat belongs to the target.
 */
export type TargetResolution = { status: "pending" } | { status: "resolved"; chat?: ResolvedChat };

function resolvedChat(probe: Extract<ConversationProbe, { status: "exists" }>): ResolvedChat {
  return { id: probe.data.id, engine: probe.data.engine };
}

/** The most recent OPEN chat of a project (open order = strip order). */
export function resolveProjectTarget(
  folderId: string,
  openRefs: readonly string[],
  probes: ProbeMap,
): TargetResolution {
  for (const ref of openRefs) {
    const probe = probes[ref];
    if (!probe || probe.status === "unknown") return { status: "pending" };
    if (probe.status === "gone") continue;
    if (probe.data.workspaceMode === "project" && probe.data.workspaceFolderId === folderId) {
      return { status: "resolved", chat: resolvedChat(probe) };
    }
  }
  return { status: "resolved" };
}

/** The current active standalone chat, else the most recent OPEN standalone. */
export function resolveChatsTarget(
  activeRef: string | null,
  openRefs: readonly string[],
  probes: ProbeMap,
): TargetResolution {
  if (activeRef) {
    const probe = probes[activeRef];
    if (!probe || probe.status === "unknown") return { status: "pending" };
    if (probe.status === "exists" && probe.data.workspaceMode !== "project") {
      return { status: "resolved", chat: resolvedChat(probe) };
    }
  }
  for (const ref of openRefs) {
    if (ref === activeRef) continue;
    const probe = probes[ref];
    if (!probe || probe.status === "unknown") return { status: "pending" };
    if (probe.status === "exists" && probe.data.workspaceMode !== "project") {
      return { status: "resolved", chat: resolvedChat(probe) };
    }
  }
  return { status: "resolved" };
}

// ── Presentation ─────────────────────────────────────────────────────────

export interface ContextProject {
  id: string;
  label: string;
}

export function ContextTabsView({
  projects,
  dismissedProjects,
  selectedFolderId,
  folderError,
  onSelectProject,
  onSelectChats,
  onCloseProject,
  onReopenProject,
  onRetryFolders,
}: {
  projects: readonly ContextProject[];
  dismissedProjects: readonly ContextProject[];
  selectedFolderId: string | null;
  folderError: boolean;
  onSelectProject: (folderId: string) => void;
  onSelectChats: () => void;
  onCloseProject: (folderId: string) => void;
  onReopenProject: (folderId: string) => void;
  onRetryFolders: () => void;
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
  icon,
  label,
  title,
  onClick,
  onClose,
  closeLabel,
}: {
  active: boolean;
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
        title={title}
        onClick={onClick}
        className="flex h-full min-w-0 items-center gap-1 rounded px-1.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <span aria-hidden="true" className="shrink-0">
          {icon}
        </span>
        <span className="truncate">{label}</span>
      </button>
      {onClose && (
        <button
          type="button"
          aria-label={closeLabel}
          title={closeLabel}
          onClick={onClose}
          className="mr-0.5 flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 outline-none hover:bg-[var(--sidebar-row-hover-soft)] hover:text-foreground focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-ring group-hover:opacity-100"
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
  const folders = useFoldersStore((s) => s.folders);
  const foldersLoaded = useFoldersStore((s) => s.foldersLoaded);
  const ensureFoldersLoaded = useFoldersStore((s) => s.ensureFoldersLoaded);
  const [folderError, setFolderError] = useState(false);
  const localActiveKey = useChatTabsStore((s) => s.localActiveKey);
  const hasLocalDraft = useChatTabsStore((s) => s.hasLocalDraft);
  const detachedRefs = useChatTabsStore((s) => s.detachedRefs);
  const sharedTabs = usePreferencesStore((s) => s.snapshot?.sharedTabs);
  const activeContextId = useContextTabsStore((s) => s.activeContextId);
  const setActiveContext = useContextTabsStore((s) => s.setActiveContext);
  const rememberChat = useContextTabsStore((s) => s.rememberChat);
  const dismissedContextIds = useContextTabsStore((s) => s.dismissedContextIds);
  const dismissContext = useContextTabsStore((s) => s.dismissContext);
  const reopenContext = useContextTabsStore((s) => s.reopenContext);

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
    () =>
      openTabs
        .filter((tab) => tab.kind === "chat" && tab.ref !== NEW_DRAFT_TAB_ID)
        .map((tab) => tab.ref),
    [openTabs],
  );
  const openRefKey = openRefs.join("\n");

  // Metadata for exactly the open refs (bounded cache, in-flight dedupe).
  const [probes, setProbes] = useState<Record<string, ConversationProbe>>({});
  useEffect(() => {
    let cancelled = false;
    for (const ref of openRefKey ? openRefKey.split("\n") : []) {
      void getConversationMeta(ref).then((probe) => {
        if (cancelled) return;
        setProbes((previous) => ({ ...previous, [ref]: probe }));
      });
    }
    return () => {
      cancelled = true;
    };
  }, [openRefKey]);

  const activeRef = useMemo(() => {
    const parsed = localActiveKey ? parseTabKey(localActiveKey) : null;
    return parsed && parsed.ref !== NEW_DRAFT_TAB_ID ? parsed.ref : null;
  }, [localActiveKey]);
  const activeProbe = activeRef ? probes[activeRef] : undefined;
  // Undefined = not settled yet (keep the remembered selection). The
  // discriminator is workspaceMode, never folder-id nullability: a simple chat
  // also carries a hidden per-chat folder id.
  const derivedContextId =
    activeProbe?.status === "exists"
      ? activeProbe.data.workspaceMode === "project"
        ? (activeProbe.data.workspaceFolderId ?? null)
        : null
      : undefined;
  const displayedContextId = derivedContextId !== undefined ? derivedContextId : activeContextId;

  useEffect(() => {
    if (activeRef && derivedContextId !== undefined) rememberChat(derivedContextId, activeRef);
  }, [activeRef, derivedContextId, rememberChat]);

  const projectFolders = useMemo(
    () => folders.filter((folder) => folder.kind !== "chat"),
    [folders],
  );
  const dismissed = useMemo(
    () => projectFolders.filter((folder) => dismissedContextIds.includes(folder.id)),
    [projectFolders, dismissedContextIds],
  );
  const visible = useMemo(
    () => projectFolders.filter((folder) => !dismissedContextIds.includes(folder.id)),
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

  const selectProject = (folderId: string) => {
    setActiveContext(folderId);
    const target = resolveProjectTarget(folderId, openRefs, probes);
    if (target.status === "pending") return;
    if (target.chat) {
      navigate(threadUrl(target.chat.id, target.chat.engine));
      return;
    }
    // No open chat: start a project-scoped draft through the existing flow.
    useWelcomeScopeStore.getState().setScope({ mode: "project", folderId });
    navigate(ROUTES.CHAT_NEW);
  };

  const selectChats = () => {
    setActiveContext(null);
    const target = resolveChatsTarget(activeRef, openRefs, probes);
    if (target.status === "pending") return;
    if (target.chat) {
      navigate(threadUrl(target.chat.id, target.chat.engine));
      return;
    }
    useWelcomeScopeStore.getState().setScope({ mode: "simple", folderId: null });
    navigate(ROUTES.CHAT_NEW);
  };

  return (
    <ContextTabsView
      projects={foldersLoaded ? visible.map(toProject) : []}
      dismissedProjects={foldersLoaded ? dismissed.map(toProject) : []}
      selectedFolderId={displayedContextId}
      folderError={folderError}
      onSelectProject={selectProject}
      onSelectChats={selectChats}
      onCloseProject={dismissContext}
      onReopenProject={reopenContext}
      onRetryFolders={loadFolders}
    />
  );
}
