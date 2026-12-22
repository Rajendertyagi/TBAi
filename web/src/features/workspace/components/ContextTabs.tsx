/**
 * Top workspace-context strip (project names + one `Chats` entry).
 *
 * This is the TOP level of the dual-level tab architecture: it switches the
 * whole workspace context. The LOWER level stays Dockview's own group tab bars
 * (chat threads and docked tools). It is window chrome, not a Dockview group.
 *
 * Selection is the existing shared-portable `foldersStore.selectedFolderId`
 * (`null` = the standalone `Chats` context) - no second project registry and no
 * new store. `chatTabs` membership stays authoritative for which chats are
 * open; this strip only navigates.
 *
 * `ContextTabsView` is presentational so the strip can be tested without the
 * app's data hooks; `ContextTabs` is the container that wires stores + router.
 */
import { useMemo, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { Folder, MessageSquare } from "lucide-react";
import { contextTabsConfig } from "../../../config/contextTabs";
import { ROUTES } from "../../../config/navigation";
import { cn } from "../../../lib/utils";
import { useFoldersStore } from "../../folders/state/foldersStore";
import { usePreferencesStore } from "../../preferences/state/preferencesStore";
import {
  useConversationsList,
  type ConversationItem,
} from "../../sidebar/hooks/useConversationsList";
import {
  NEW_DRAFT_TAB_ID,
  parseTabKey,
  threadUrl,
  useChatTabsStore,
} from "../../chat/state/chatTabs";
import { useWelcomeScopeStore } from "../../chat/state/welcomeScope";

const { copy, limits } = contextTabsConfig;

/**
 * The project chat a project top tab should activate: the most recent OPEN
 * chat of that project, or undefined when none of its chats is open.
 */
export function pickProjectTarget(
  items: readonly ConversationItem[],
  folderId: string,
  openRefs: ReadonlySet<string>,
): ConversationItem | undefined {
  return items.find(
    (item) =>
      item.workspaceMode === "project" &&
      item.workspaceFolderId === folderId &&
      openRefs.has(item.remoteId),
  );
}

/**
 * The standalone chat a `Chats` top tab should activate: the active standalone
 * chat when it still is one, else the most recent OPEN standalone chat (the
 * active key becomes the new-chat draft while a project draft is displayed, so
 * the remembered open set is the fallback).
 */
export function pickChatsTarget(
  items: readonly ConversationItem[],
  activeRef: string | null,
  openRefs: ReadonlySet<string>,
): ConversationItem | undefined {
  const standalone = items.filter((item) => item.workspaceMode !== "project");
  if (activeRef) {
    const active = standalone.find((item) => item.remoteId === activeRef);
    if (active) return active;
  }
  return standalone.find((item) => openRefs.has(item.remoteId));
}

export interface ContextProject {
  id: string;
  label: string;
}

export function ContextTabsView({
  projects,
  selectedFolderId,
  onSelectProject,
  onSelectChats,
}: {
  projects: readonly ContextProject[];
  selectedFolderId: string | null;
  onSelectProject: (folderId: string) => void;
  onSelectChats: () => void;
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
        />
      ))}
    </div>
  );
}

function ContextTab({
  active,
  icon,
  label,
  title,
  onClick,
}: {
  active: boolean;
  icon: ReactNode;
  label: string;
  title: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      title={title}
      onClick={onClick}
      className={cn(
        "flex h-6 max-w-[9rem] shrink-0 items-center gap-1 rounded px-1.5 text-xs outline-none transition-colors focus-visible:ring-1 focus-visible:ring-ring",
        active
          ? "bg-[var(--sidebar-row-active)] text-foreground"
          : "text-muted-foreground hover:bg-[var(--sidebar-row-hover-soft)] hover:text-foreground",
      )}
    >
      <span aria-hidden="true" className="shrink-0">
        {icon}
      </span>
      <span className="truncate">{label}</span>
    </button>
  );
}

export function ContextTabs() {
  const navigate = useNavigate();
  const folders = useFoldersStore((s) => s.folders);
  const foldersLoaded = useFoldersStore((s) => s.foldersLoaded);
  const selectedFolderId = useFoldersStore((s) => s.selectedFolderId);
  const setSelectedFolder = useFoldersStore((s) => s.setSelectedFolder);
  const setScope = useWelcomeScopeStore((s) => s.setScope);
  const localActiveKey = useChatTabsStore((s) => s.localActiveKey);
  const sharedTabs = usePreferencesStore((s) => s.snapshot?.sharedTabs);
  const { items } = useConversationsList({
    status: "regular",
    limit: limits.conversationScan,
  });

  const projects = useMemo(
    () =>
      folders
        .filter((folder) => folder.kind !== "chat")
        .map((folder) => ({ id: folder.id, label: folder.alias || folder.name })),
    [folders],
  );

  /** Conversations currently open in this window (chatTabs membership). */
  const openRefs = useMemo(() => {
    const refs = new Set<string>();
    for (const tab of sharedTabs ?? []) refs.add(tab.ref);
    const parsed = localActiveKey ? parseTabKey(localActiveKey) : null;
    if (parsed && parsed.ref !== NEW_DRAFT_TAB_ID) refs.add(parsed.ref);
    return refs;
  }, [sharedTabs, localActiveKey]);

  const selectProject = (folderId: string) => {
    setSelectedFolder(folderId);
    setScope({ mode: "project", folderId });
    const target = pickProjectTarget(items, folderId, openRefs);
    if (target) {
      navigate(threadUrl(target.remoteId, target.engine));
      return;
    }
    // No open chat for this project: the new-chat surface shows its scope.
    navigate(ROUTES.CHAT_NEW);
  };

  const selectChats = () => {
    setSelectedFolder(null);
    setScope({ mode: "simple", folderId: null });
    const parsed = localActiveKey ? parseTabKey(localActiveKey) : null;
    const target = pickChatsTarget(
      items,
      parsed && parsed.ref !== NEW_DRAFT_TAB_ID ? parsed.ref : null,
      openRefs,
    );
    navigate(target ? threadUrl(target.remoteId, target.engine) : ROUTES.CHAT_NEW);
  };

  return (
    <ContextTabsView
      projects={foldersLoaded ? projects : []}
      selectedFolderId={selectedFolderId}
      onSelectProject={selectProject}
      onSelectChats={selectChats}
    />
  );
}
