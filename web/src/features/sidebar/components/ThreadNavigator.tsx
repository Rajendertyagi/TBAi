import { useEffect, type RefObject } from "react";
import { Download, FolderOpenDot, MessageSquarePlus, Plus } from "lucide-react";
import {
  sidebarConfig,
  sectionLabel,
  type SidebarSectionCollapsed,
  type SidebarSectionId,
} from "../../../config/sidebar";
import { useDesktopLayout } from "../../desktop/state/desktopLayout";
import { useFoldersStore } from "../../folders/state/foldersStore";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../../components/ui/dropdown-menu";
import { useConversationsList } from "../hooks/useConversationsList";
import type { UseConversationsListResult } from "../hooks/useConversationsList";
import { FoldersSection } from "./FoldersSection";
import { SearchResults } from "./SearchResults";
import { SidebarSection } from "./SidebarSection";
import { SidebarThreadRow } from "./SidebarThreadRow";

/**
 * The left area's thread list, project-grouped: every registered folder is a
 * group holding its own project chats, and simple (non-folder) chats follow in
 * their own group. Both groups are scoped server-side and never overlap, so
 * every conversation appears exactly once and no chat is listed twice.
 *
 * This is the ONE thread surface on the left. It reuses the existing folder
 * registry (`foldersStore`) and conversation rows; it introduces no second
 * project registry. Row actions and the Direct/OpenCode distinction live in
 * the shared `SidebarThreadRow` used by both groups.
 *
 * The persisted section order is respected - "project groups first, then
 * simple chats" is the default order, and the owner can reorder sections from
 * the sidebar's view menu.
 */
export interface ThreadNavigatorProps {
  /** The scroll container, shared with the sidebar header's locate-active. */
  listRef: RefObject<HTMLDivElement | null>;
  /** Known sections in persisted top-to-bottom order. */
  sections: readonly SidebarSectionId[];
  sectionCollapsed: SidebarSectionCollapsed;
  onSectionCollapsedChange: (id: SidebarSectionId, collapsed: boolean) => void;
  onOpenThread: (remoteId: string, engine?: string | null) => void;
  onNewProjectChat: () => void;
  onAddFolder: () => void;
  onNewChat: () => void;
  onImportOpenCode: () => void;
}

export function ThreadNavigator({
  listRef,
  sections,
  sectionCollapsed,
  onSectionCollapsedChange,
  onOpenThread,
  onNewProjectChat,
  onAddFolder,
  onNewChat,
  onImportOpenCode,
}: ThreadNavigatorProps) {
  const copy = sidebarConfig.copy;
  const searchQuery = useDesktopLayout((s) => s.searchQuery);
  const setSearchQuery = useDesktopLayout((s) => s.setSearchQuery);
  const sidebarSort = useDesktopLayout((s) => s.sidebarSort);
  const showCompleted = useDesktopLayout((s) => s.showCompleted);
  const ensureFoldersLoaded = useFoldersStore((s) => s.ensureFoldersLoaded);
  const folderCount = useFoldersStore((s) => s.folders.length);

  // Folders load here rather than inside `FoldersSection`: the section's count
  // badge must be right even while the section is collapsed and its content is
  // unmounted.
  useEffect(() => {
    void ensureFoldersLoaded();
  }, [ensureFoldersLoaded]);

  const isExpanded = (id: SidebarSectionId): boolean => !sectionCollapsed[id];

  // `searchQuery` is already debounced in the store, so the sections stay put
  // for the settle window instead of collapsing out from under the user
  // mid-keystroke. Searching swaps the whole section area for one global list.
  const isSearching = searchQuery.trim().length >= sidebarConfig.searchMinLength;
  // The simple-chats list is owned HERE because the section header's badge
  // needs the filtered TOTAL even while a search replaces the rows. `enabled`
  // silences the request during a search and re-runs the fetch (effect
  // dependency) when the search ends, so the list is never stale.
  const chats = useConversationsList({
    order: sidebarSort,
    status: showCompleted ? undefined : "regular",
    workspaceMode: "simple",
    enabled: !isSearching,
  });

  return (
    <div ref={listRef} className="flex min-h-0 flex-1 flex-col overflow-y-auto px-1.5 pt-1.5 pb-2">
      <div className="flex flex-col gap-2">
        {isSearching ? (
          <SearchResults
            search={searchQuery}
            onOpenThread={onOpenThread}
            onClearSearch={() => setSearchQuery("")}
          />
        ) : (
          sections.map((id) => {
            const expanded = isExpanded(id);
            const setExpanded = (v: boolean) => {
              onSectionCollapsedChange(id, !v);
            };
            return (
              <SidebarSection
                key={id}
                id={id}
                label={sectionLabel(id)}
                count={id === "folders" ? folderCount : chats.total}
                expanded={expanded}
                onExpandedChange={setExpanded}
                actions={
                  id === "folders" ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          title={copy.addToSection}
                          aria-label={copy.addToSection}
                          className="flex size-5 items-center justify-center rounded-md text-muted-foreground/90 outline-none transition-colors duration-150 hover:bg-background hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
                        >
                          <Plus className="size-3.5" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="min-w-44">
                        <DropdownMenuItem onSelect={onNewProjectChat}>
                          <MessageSquarePlus className="size-4" />
                          {copy.newProjectChat}
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={onAddFolder}>
                          <FolderOpenDot className="size-4" />
                          {copy.openFolder}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          title={copy.addToSection}
                          aria-label={copy.addToSection}
                          className="flex size-5 items-center justify-center rounded-md text-muted-foreground/90 outline-none transition-colors duration-150 hover:bg-background hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
                        >
                          <Plus className="size-3.5" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="min-w-44">
                        <DropdownMenuItem onSelect={onNewChat}>
                          <Plus className="size-4" />
                          {copy.newChat}
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={onImportOpenCode}>
                          <Download className="size-4" />
                          Import from OpenCode
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )
                }
              >
                {id === "folders" && <FoldersSection onOpenThread={onOpenThread} />}
                {id === "chats" && <SimpleChatsItems list={chats} onOpenThread={onOpenThread} />}
              </SidebarSection>
            );
          })
        )}
      </div>
    </div>
  );
}

/**
 * Non-folder ("simple") threads with session paging + empty state.
 *
 * Scoped server-side to `workspaceMode: "simple"` so a project chat can never
 * appear here - folder chats belong to their folder, and nothing else lists
 * them. The list itself is owned by `ThreadNavigator` (its total feeds the
 * section badge); this component only renders it.
 */
function SimpleChatsItems({
  list,
  onOpenThread,
}: {
  list: UseConversationsListResult;
  onOpenThread: (remoteId: string, engine?: string | null) => void;
}) {
  const copy = sidebarConfig.copy;
  const { items, isLoading, hasMore, loadMore, refetch } = list;

  return (
    <div className="relative flex flex-col gap-0.5 pl-3">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1.5 top-0 bottom-2 w-px bg-muted-foreground/20"
      />
      {items.map((item) => (
        <SidebarThreadRow
          key={item.remoteId}
          item={item}
          onOpenThread={onOpenThread}
          onMutate={refetch}
        />
      ))}

      {hasMore && (
        <button
          type="button"
          onClick={loadMore}
          className="mt-1 w-full rounded-md border border-border px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          {copy.loadMore}
        </button>
      )}

      {isLoading && items.length === 0 && (
        <div className="space-y-2 px-1 py-2" role="status" aria-label="Loading conversations">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-[var(--sidebar-row-height)] rounded-[var(--sidebar-row-radius)] bg-muted animate-pulse"
            />
          ))}
        </div>
      )}

      {!isLoading && items.length === 0 && (
        <div className="px-3 py-6 text-center text-xs text-muted-foreground">
          {copy.noNonFolderChats}
        </div>
      )}
    </div>
  );
}
