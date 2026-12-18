import { create } from "zustand";
import { persist } from "zustand/middleware";
import {
  SIDEBAR_DEFAULT_WIDTH,
  clamp,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_MAX_WIDTH,
  RIGHT_PANEL_DEFAULT_WIDTH,
} from "../../../lib/window-chrome";
import {
  clampRightPanelWidth,
  resolveRightPanelLayout,
  type NarrowPriority,
} from "../../right-panel/layout";
import {
  sidebarConfig,
  type SidebarSectionCollapsed,
  type SidebarSectionId,
  type SidebarSortMode,
} from "../../../config/sidebar";
import { DEFAULT_CHAT_WIDTH, type ChatWidth } from "../../../config/chat";
import { moveSectionInOrder } from "./sidebarSections";
import { usePreferencesStore } from "../../preferences/state/preferencesStore";

function patchDesktop(desktop: Record<string, unknown>): void {
  void usePreferencesStore
    .getState()
    .patchPreferences({ desktop })
    .catch(() => {});
}

/** The workbench views the right panel can show. Preview and Browser are scaffolds in P1. */
export type RightPanelTab = "preview" | "browser";

/** Type guard for persisted payloads and UI input. */
export function isRightPanelTab(value: unknown): value is RightPanelTab {
  return value === "preview" || value === "browser";
}

/**
 * Desktop chrome layout + sidebar view preferences.
 * SQLite is authoritative for shared portable desktop fields; this store holds
 * current UI state and patches SQLite on user changes. `sidebarWidth` and the
 * right workbench's visibility/tab/width are persisted locally
 * (device-specific). Before hydration, defaults are used.
 */
interface DesktopLayoutState {
  sidebarVisible: boolean;
  statusBarVisible: boolean;
  /** Local/device-only (persisted). */
  sidebarWidth: number;
  /** Right workbench visibility (device-local). UI-only: never touches chat state. */
  rightPanelVisible: boolean;
  /** Last workbench view (device-local; per-scope state arrives with P2). */
  rightPanelTab: RightPanelTab;
  /** Right workbench width in px (device-local, clamped to the token bounds). */
  rightPanelWidth: number;
  /**
   * Which pane wins while the workbench floats at a narrow width: the last
   * user action among the two. TRANSIENT - deliberately absent from
   * `PersistedLayoutLocal`, `partialize` and `migratePersisted`, so it resets
   * to "workbench" on every launch and never becomes a preference.
   */
  narrowPriority: NarrowPriority;
  chatWidth: ChatWidth;
  sidebarSort: SidebarSortMode;
  sectionOrder: readonly SidebarSectionId[];
  sectionCollapsed: SidebarSectionCollapsed;
  showCompleted: boolean;
  spellCheck: boolean;
  /** Transient search UI (never persisted). */
  searchInput: string;
  searchQuery: string;
  searchOpen: boolean;
  searchFocusRequest: number;
  toggleSidebar: () => void;
  toggleStatusBar: () => void;
  setSidebar: (v: boolean) => void;
  setStatusBar: (v: boolean) => void;
  setSidebarWidth: (w: number) => void;
  toggleRightPanel: () => void;
  setRightPanelVisible: (v: boolean) => void;
  setRightPanelTab: (tab: RightPanelTab) => void;
  setRightPanelWidth: (w: number) => void;
  setChatWidth: (w: ChatWidth) => void;
  setSidebarSort: (sort: SidebarSortMode) => void;
  moveSection: (id: SidebarSectionId, delta: number) => void;
  setSectionCollapsed: (id: SidebarSectionId, collapsed: boolean) => void;
  setAllSectionsCollapsed: (collapsed: boolean) => void;
  setShowCompleted: (v: boolean) => void;
  setSpellCheck: (v: boolean) => void;
  setSearchInput: (q: string) => void;
  setSearchQuery: (q: string) => void;
  setSearchOpen: (open: boolean) => void;
  requestSearchFocus: () => void;
}

interface PersistedLayoutLocal {
  sidebarWidth: number;
  rightPanelVisible: boolean;
  rightPanelTab: RightPanelTab;
  rightPanelWidth: number;
}

const STORE_VERSION = 3;

let searchSettleTimer: ReturnType<typeof setTimeout> | null = null;

function cancelSearchSettle(): void {
  if (searchSettleTimer === null) return;
  clearTimeout(searchSettleTimer);
  searchSettleTimer = null;
}

function defaultState(): Omit<
  DesktopLayoutState,
  | "toggleSidebar"
  | "toggleStatusBar"
  | "setSidebar"
  | "setStatusBar"
  | "setSidebarWidth"
  | "toggleRightPanel"
  | "setRightPanelVisible"
  | "setRightPanelTab"
  | "setRightPanelWidth"
  | "setChatWidth"
  | "setSidebarSort"
  | "moveSection"
  | "setSectionCollapsed"
  | "setAllSectionsCollapsed"
  | "setShowCompleted"
  | "setSpellCheck"
  | "setSearchInput"
  | "setSearchQuery"
  | "setSearchOpen"
  | "requestSearchFocus"
> {
  return {
    sidebarVisible: true,
    statusBarVisible: true,
    sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
    // Closed by default on a fresh launch (chat starts full-width, like Codeg);
    // opening it is a user action, restored per device.
    rightPanelVisible: false,
    rightPanelTab: "preview",
    rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
    // Transient intent, never persisted: a fresh launch favours the workbench.
    narrowPriority: "workbench",
    chatWidth: DEFAULT_CHAT_WIDTH,
    sidebarSort: sidebarConfig.defaultSort,
    sectionOrder: sidebarConfig.defaultSectionOrder,
    sectionCollapsed: {},
    showCompleted: false,
    spellCheck: true,
    searchInput: "",
    searchQuery: "",
    searchOpen: false,
    searchFocusRequest: 0,
  };
}

/**
 * Validate a persisted device-local layout payload.
 * Each field falls back independently, so one corrupt value cannot reset the
 * others; the workbench width is clamped to the shared token bounds.
 */
export function migratePersisted(persisted: unknown): PersistedLayoutLocal {
  if (typeof persisted !== "object" || persisted === null) {
    return {
      sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
      rightPanelVisible: false,
      rightPanelTab: "preview",
      rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
    };
  }
  const p = persisted as Record<string, unknown>;
  return {
    sidebarWidth:
      typeof p.sidebarWidth === "number" && Number.isFinite(p.sidebarWidth)
        ? clamp(p.sidebarWidth, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH)
        : SIDEBAR_DEFAULT_WIDTH,
    rightPanelVisible: typeof p.rightPanelVisible === "boolean" ? p.rightPanelVisible : false,
    rightPanelTab: isRightPanelTab(p.rightPanelTab) ? p.rightPanelTab : "preview",
    rightPanelWidth:
      typeof p.rightPanelWidth === "number" && Number.isFinite(p.rightPanelWidth)
        ? clampRightPanelWidth(p.rightPanelWidth)
        : RIGHT_PANEL_DEFAULT_WIDTH,
  };
}

/**
 * True when the workbench currently hides the navigator even though the
 * navigator's persisted visibility is true. The sidebar toggle must then mean
 * "bring it back", not "flip the preference that is already true".
 *
 * Reads the live viewport because the contest only exists at narrow widths;
 * without a window (unit tests) nothing is ever transiently collapsed.
 */
function sidebarIsTransientlyCollapsed(
  s: Pick<
    DesktopLayoutState,
    "sidebarVisible" | "sidebarWidth" | "rightPanelVisible" | "rightPanelWidth" | "narrowPriority"
  >,
): boolean {
  if (typeof window === "undefined") return false;
  return resolveRightPanelLayout({
    windowWidth: window.innerWidth,
    sidebarVisible: s.sidebarVisible,
    sidebarWidth: s.sidebarWidth,
    rightPanelWidth: s.rightPanelWidth,
    narrowPriority: s.narrowPriority,
  }).collapseSidebar;
}

/**
 * True when the workbench currently renders nothing even though its persisted
 * visibility is true - the navigator holds the narrow priority. The workbench
 * toggle must then mean "bring it back", not "hide the preference that is
 * already true".
 *
 * Mirrors `sidebarIsTransientlyCollapsed`: reads the live viewport because the
 * contest only exists at narrow widths; without a window (unit tests) nothing
 * is ever transiently suppressed.
 */
function rightPanelIsTransientlySuppressed(
  s: Pick<
    DesktopLayoutState,
    "sidebarVisible" | "sidebarWidth" | "rightPanelVisible" | "rightPanelWidth" | "narrowPriority"
  >,
): boolean {
  if (typeof window === "undefined") return false;
  return resolveRightPanelLayout({
    windowWidth: window.innerWidth,
    sidebarVisible: s.sidebarVisible,
    sidebarWidth: s.sidebarWidth,
    rightPanelWidth: s.rightPanelWidth,
    narrowPriority: s.narrowPriority,
  }).suppressWorkbench;
}

export const useDesktopLayout = create<DesktopLayoutState>()(
  persist<DesktopLayoutState, [], [], PersistedLayoutLocal>(
    (set) => ({
      ...defaultState(),
      toggleSidebar: () =>
        set((s) => {
          // Narrow + floating: the navigator may be transiently collapsed by
          // the workbench while its preference stays true. One click restores
          // it by switching the priority - no preference is written.
          if (s.rightPanelVisible && s.sidebarVisible && sidebarIsTransientlyCollapsed(s)) {
            return { narrowPriority: "sidebar" };
          }
          const sidebarVisible = !s.sidebarVisible;
          patchDesktop({ sidebarVisible });
          // Opening the navigator is the last action: it wins the narrow
          // contest. On wide windows the resolver ignores the signal.
          return sidebarVisible
            ? { sidebarVisible, narrowPriority: "sidebar" }
            : { sidebarVisible };
        }),
      toggleStatusBar: () =>
        set((s) => {
          const statusBarVisible = !s.statusBarVisible;
          patchDesktop({ statusBarVisible });
          return { statusBarVisible };
        }),
      setSidebar: (v) => {
        // An explicit open (search, commands) also takes the narrow priority.
        set(v ? { sidebarVisible: v, narrowPriority: "sidebar" } : { sidebarVisible: v });
        patchDesktop({ sidebarVisible: v });
      },
      setStatusBar: (v) => {
        set({ statusBarVisible: v });
        patchDesktop({ statusBarVisible: v });
      },
      setSidebarWidth: (w) => set({ sidebarWidth: clamp(w, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH) }),
      // Showing the workbench is the last action: it wins the narrow contest.
      // Hiding it writes no priority. Both stay UI-only.
      toggleRightPanel: () =>
        set((s) => {
          // Narrow + floating: the navigator may hold the priority, so the
          // workbench renders nothing while its preference stays true. One
          // click restores it by switching the priority - no preference is
          // written, and it is not a second toggle. Mirrors toggleSidebar.
          if (s.rightPanelVisible && rightPanelIsTransientlySuppressed(s)) {
            return { narrowPriority: "workbench" };
          }
          const rightPanelVisible = !s.rightPanelVisible;
          return rightPanelVisible
            ? { rightPanelVisible, narrowPriority: "workbench" }
            : { rightPanelVisible };
        }),
      setRightPanelVisible: (v) =>
        set(v ? { rightPanelVisible: v, narrowPriority: "workbench" } : { rightPanelVisible: v }),
      setRightPanelTab: (tab) => set({ rightPanelTab: tab }),
      setRightPanelWidth: (w) => set({ rightPanelWidth: clampRightPanelWidth(w) }),
      setChatWidth: (w) => {
        set({ chatWidth: w });
        patchDesktop({ chatWidth: w });
      },
      setSidebarSort: (sort) => {
        set({ sidebarSort: sort });
        patchDesktop({ sidebarSort: sort });
      },
      moveSection: (id, delta) =>
        set((s) => {
          const sectionOrder = moveSectionInOrder(s.sectionOrder, id, delta);
          if (sectionOrder === s.sectionOrder) return s;
          patchDesktop({ sectionOrder });
          return { sectionOrder };
        }),
      setSectionCollapsed: (id, collapsed) =>
        set((s) => {
          const sectionCollapsed = { ...s.sectionCollapsed, [id]: collapsed };
          patchDesktop({ sectionCollapsed });
          return { sectionCollapsed };
        }),
      setAllSectionsCollapsed: (collapsed) =>
        set((s) => {
          const next: SidebarSectionCollapsed = {};
          for (const id of s.sectionOrder) next[id] = collapsed;
          patchDesktop({ sectionCollapsed: next });
          return { sectionCollapsed: next };
        }),
      setShowCompleted: (v) => {
        set({ showCompleted: v });
        patchDesktop({ showCompleted: v });
      },
      setSpellCheck: (v) => {
        set({ spellCheck: v });
        patchDesktop({ spellCheck: v });
      },
      setSearchInput: (q) => {
        set({ searchInput: q });
        if (q === "") {
          cancelSearchSettle();
          set({ searchQuery: "" });
          return;
        }
        cancelSearchSettle();
        searchSettleTimer = setTimeout(() => {
          searchSettleTimer = null;
          set({ searchQuery: q });
        }, sidebarConfig.searchDebounceMs);
      },
      setSearchQuery: (q) => {
        cancelSearchSettle();
        set({ searchInput: q, searchQuery: q });
      },
      setSearchOpen: (open) => set({ searchOpen: open }),
      requestSearchFocus: () => set((s) => ({ searchFocusRequest: s.searchFocusRequest + 1 })),
    }),
    {
      name: "tbai:desktopLayout",
      version: STORE_VERSION,
      migrate: (persisted) => migratePersisted(persisted),
      // Device-local only: the sidebar and workbench geometry. Everything else
      // in this store is SQLite-authoritative shared preference.
      partialize: (s) => ({
        sidebarWidth: s.sidebarWidth,
        rightPanelVisible: s.rightPanelVisible,
        rightPanelTab: s.rightPanelTab,
        rightPanelWidth: s.rightPanelWidth,
      }),
      merge: (persisted, current) => {
        const local = migratePersisted(persisted);
        return { ...current, ...local };
      },
    },
  ),
);
