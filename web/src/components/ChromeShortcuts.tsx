import { useEffect } from "react";
import { useNavigate } from "react-router";
import { isTauri } from "../lib/platform";
import { isComposing } from "../lib/ime";
import {
  NEW_DRAFT_TAB_ID,
  urlForTab,
  useChatTabsStore,
  visibleTabs,
  type Tab,
} from "../features/chat/state/chatTabs";
import { useContextTabsStore } from "../features/workspace/state/contextTabsStore";
import {
  CHATS_CONTEXT,
  getContextTabOrder,
  tabBelongsToContext,
} from "../features/workspace/state/workspaceContext";
import { useDesktopLayout } from "../features/desktop/state/desktopLayout";
import { ROUTES } from "../config/navigation";

/**
 * Tabs of the DISPLAYED workspace context, in strip order.
 *
 * Ctrl+Tab and Ctrl+1..9 are about what the user is looking at: a global list
 * would make Ctrl+2 in project Alpha jump to a chat of project Beta. Placement
 * is the same window-local authority the multi-context workspace uses; the
 * draft tab belongs to the displayed context by construction.
 */
function displayedContextTabs(): Tab[] {
  const contexts = useContextTabsStore.getState();
  const displayed = contexts.activeContextId ?? CHATS_CONTEXT;
  const activeKey = useChatTabsStore.getState().localActiveKey;
  const filtered = visibleTabs(useChatTabsStore.getState()).filter(
    (tab) =>
      tab.kind === "draft" ||
      tab.ref === NEW_DRAFT_TAB_ID ||
      tabBelongsToContext({
        placedContextId: contexts.chatContextById[tab.ref],
        contextKey: displayed,
        isActive: tab.key === activeKey,
      }),
  );
  // Dockview is the sole visual tab-order authority: a drag reorder is
  // window-local layout state, so cycling follows the live Dockview order
  // when the displayed context's provider is mounted. Tabs the provider does
  // not know (e.g. a detached presentation) keep membership order after it.
  const order = getContextTabOrder(displayed);
  if (!order || order.length === 0) return filtered;
  const index = new Map(order.map((key, position) => [key, position]));
  return filtered
    .map((tab, position) => ({ tab, position }))
    .sort((a, b) => {
      const ai = index.get(a.tab.key) ?? Number.POSITIVE_INFINITY;
      const bi = index.get(b.tab.key) ?? Number.POSITIVE_INFINITY;
      return ai === bi ? a.position - b.position : ai - bi;
    })
    .map((entry) => entry.tab);
}

/**
 * Desktop keyboard shortcut controller (mounted only in the Tauri shell):
 *   Ctrl/Cmd+B  toggle sidebar
 *   Ctrl/Cmd+E  toggle right panel (handled by useRightPanelShortcut)
 *   Ctrl/Cmd+J  toggle terminal placeholder
 *   Ctrl/Cmd+T  new chat tab
 *   Ctrl/Cmd+W  close active tab
 *   Ctrl/Cmd+Tab / Shift+Tab  next / previous tab of the displayed context
 *   Ctrl/Cmd+1..9  jump to tab by index of the displayed context
 * These are desktop-only; the browser keeps its native shortcuts untouched.
 */
export function ChromeShortcuts() {
  const navigate = useNavigate();

  useEffect(() => {
    if (!isTauri()) return;
    const onKey = (e: KeyboardEvent) => {
      if (isComposing(e)) return;
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const store = useChatTabsStore.getState();
      const tabs = displayedContextTabs();

      if ((e.key === "b" || e.key === "B") && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        useDesktopLayout.getState().toggleSidebar();
      } else if ((e.key === "j" || e.key === "J") && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        useDesktopLayout.getState().toggleTerminal();
      } else if (e.key === "t" || e.key === "T") {
        e.preventDefault();
        store.openNewDraft();
        navigate(ROUTES.CHAT_NEW);
      } else if (e.key === "w" || e.key === "W") {
        e.preventDefault();
        if (store.localActiveKey) store.close(store.localActiveKey);
      } else if (e.key === "Tab") {
        e.preventDefault();
        if (tabs.length === 0) return;
        const idx = tabs.findIndex((t) => t.key === store.localActiveKey);
        const next = e.shiftKey ? (idx - 1 + tabs.length) % tabs.length : (idx + 1) % tabs.length;
        const tab = tabs[next];
        if (tab) {
          store.selectLocal(tab.key);
          navigate(urlForTab(tab));
        }
      } else if (/^[1-9]$/.test(e.key)) {
        e.preventDefault();
        const tab = tabs[Number(e.key) - 1];
        if (tab) {
          store.selectLocal(tab.key);
          navigate(urlForTab(tab));
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate]);

  return null;
}
