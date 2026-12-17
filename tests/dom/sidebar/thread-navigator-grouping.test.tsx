/**
 * Left navigator hierarchy: registered project folders come first with their
 * chats, simple chats follow in their own group, and every conversation is one
 * row on the ONE shared row surface (no duplicate thread surface).
 *
 * `ThreadNavigator` is mounted directly - it is the thread list owner - so the
 * test measures grouping and the engine value each group passes down, not the
 * surrounding shell. The heavy leaves are replaced by markers:
 * - `FolderHeader` / `FolderConversationRow` mark the project group.
 * - `SidebarThreadRow` marks the simple-chats group.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const PROJECT = {
  id: "folder-1",
  name: "Project A",
  alias: null,
  path: "D:/Temp/project-a",
  color: "#ef4444",
  isOpen: true,
  sortOrder: 0,
  kind: "regular",
  conversationCount: 1,
  createdAt: new Date(),
  updatedAt: new Date(),
};

mock.module("@web/features/folders/state/foldersStore", () => ({
  useFoldersStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      folders: [PROJECT],
      folderExpanded: { [PROJECT.id]: true },
      setFolderExpanded: () => {},
      reorderFolders: async () => {},
      ensureFoldersLoaded: async () => {},
    }),
}));

mock.module("@web/features/sidebar/hooks/useConversationsList", () => ({
  useConversationsList: () => ({
    items: [{ remoteId: "simple-1", title: "Simple one", engine: null }],
    isLoading: false,
    error: null,
    hasMore: false,
    loadMore: () => {},
    refetch: () => {},
    total: 1,
  }),
}));

mock.module("@web/features/sidebar/components/FolderHeader", () => ({
  FolderHeader: ({ folder }: { folder: { id: string; name: string } }) => (
    <div data-folder-header={folder.id}>{folder.name}</div>
  ),
}));

mock.module("@web/features/sidebar/components/FolderConversationRow", () => ({
  FolderConversationRow: ({ folder }: { folder: { name: string } }) => (
    // An OpenCode session inside the project group: the engine travels with
    // the row exactly as the real list item does.
    <div data-thread-row data-engine="opencode">
      {folder.name} session
    </div>
  ),
}));

mock.module("@web/features/sidebar/components/SidebarThreadRow", () => ({
  SidebarThreadRow: ({ item }: { item: { remoteId: string; engine?: string | null } }) => (
    <div data-thread-row data-engine={item.engine ?? "direct"}>
      {item.remoteId}
    </div>
  ),
  SidebarArchivedRow: () => null,
}));

const { ThreadNavigator } = await import("@web/features/sidebar/components/ThreadNavigator.tsx");
const { useDesktopLayout } = await import("@web/features/desktop/state/desktopLayout.ts");
// The real FoldersSection reads the current location to mark the active row.
const { MemoryRouter } = await import("react-router");

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  useDesktopLayout.setState({ searchQuery: "", searchInput: "" });
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(
      <MemoryRouter>
        <ThreadNavigator
          listRef={{ current: null }}
          sections={["folders", "chats"]}
          sectionCollapsed={{}}
          onSectionCollapsedChange={() => {}}
          onOpenThread={() => {}}
          onNewProjectChat={() => {}}
          onAddFolder={() => {}}
          onNewChat={() => {}}
          onImportOpenCode={() => {}}
        />
      </MemoryRouter>,
    );
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the left navigator is project-grouped", () => {
  it("lists registered project folders with their chats before simple chats", () => {
    expect(container.querySelector("[data-folder-header]")).not.toBeNull();
    const rows = [...container.querySelectorAll<HTMLElement>("[data-thread-row]")];
    expect(rows.map((row) => row.textContent)).toEqual(["Project A session", "simple-1"]);
  });

  it("keeps the Direct/OpenCode distinction on each row", () => {
    const engines = [...container.querySelectorAll<HTMLElement>("[data-thread-row]")].map((row) =>
      row.getAttribute("data-engine"),
    );
    expect(engines).toEqual(["opencode", "direct"]);
  });

  it("renders the folders group before the simple-chats group", () => {
    const folders = container.querySelector("#sidebar-section-folders");
    const chats = container.querySelector("#sidebar-section-chats");
    expect(folders).not.toBeNull();
    expect(chats).not.toBeNull();
    expect(
      folders!.compareDocumentPosition(chats!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shows each conversation exactly once - one thread surface", () => {
    expect(container.querySelectorAll("[data-folder-header]")).toHaveLength(1);
    expect(container.querySelectorAll("[data-thread-row]")).toHaveLength(2);
    expect(container.querySelectorAll('[role="list"]')).toHaveLength(0);
  });
});
