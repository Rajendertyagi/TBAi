"use client";

/**
 * Production Dockview workspace (Phase 2 core + Phase E application integration).
 *
 * Thin React adapter hosting `DockviewReact`, adapting `DockviewApi` to the
 * controller's structural surface, and wiring persistence and canonical close.
 * Dockview owns spatial layout and immutable panel ids (`draft:<draftId>` for
 * drafts, canonical tab keys for opened chats); live `params.tabKey` is the
 * authoritative conversation identity across materialization and reload.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type FunctionComponent,
  type MutableRefObject,
} from "react";
import {
  DockviewReact,
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewPanelProps,
  type DockviewOrigin,
} from "dockview-react";
import "dockview-react/dist/styles/dockview.css";

import { tbaiTheme } from "../dockviewTheme";
import { DIRECT_COMPONENT, OPENCODE_COMPONENT, type PanelParams } from "../dockviewParams";
import { DockviewController, panelTabKey, toControllerApi } from "../dockviewController";
import { useCanonicalOpenTabKeys } from "../state/useCanonicalOpenTabKeys";
import {
  DOCKVIEW_LAYOUT_PERSIST_DEBOUNCE_MS,
  DOCKVIEW_LAYOUT_STORAGE_KEY,
  loadLayout,
  loadScopedLayout,
  saveLayout,
} from "../state/layoutPersistence";
import { DirectPanel } from "./DirectPanel";
import { OpenCodePanel } from "./OpenCodePanel";
import {
  isDraftKey,
  NEW_DRAFT_TAB_ID,
  parseTabKey,
  useChatTabsStore,
} from "../../chat/state/chatTabs";
import { createDockviewChatTab } from "./DockviewChatTab";
import { createDockviewHeaderActions } from "./DockviewHeaderActions";
import { activateHistoryConversation } from "../../chat/history/useDirectHistoryWindow";
import { activateWorkspacePanel, registerPanelCanonicalKey } from "../state/workspaceActivation";
import { useContextTabsStore } from "../state/contextTabsStore";
import { usePreferencesStore } from "../../preferences/state/preferencesStore";

const COMPONENTS: Record<string, FunctionComponent<IDockviewPanelProps<PanelParams>>> = {
  [DIRECT_COMPONENT]: DirectPanel,
  [OPENCODE_COMPONENT]: OpenCodePanel,
};
/** Shown when authoritative preferences never hydrate and no explicit allowlist was supplied. */
const WORKSPACE_HYDRATION_ERROR = "Workspace unavailable — reconnecting…";
/** Shown while the open-chat allowlist cannot be confirmed yet. */
const WORKSPACE_KEYS_PENDING = "Workspace loading — checking open chats…";

/** Imperative focus handle populated on `handleRef` once the API is ready. */
export interface DockviewWorkspaceHandle {
  /** Focus the panel for a canonical tab key, opening it when absent. */
  focusOrOpen(tabKey: string): void;
  /**
   * Canonical tab keys in live Dockview visual order (groups in order, panels
   * in tab order within each group). Sole visual tab-order authority for
   * keyboard cycling.
   */
  orderedTabKeys(): string[];
}

export interface DockviewWorkspaceProps {
  /** Override the canonical open tab keys (tests/harnesses). */
  openTabKeys?: readonly string[];
  /** Window-level active tab key (URL-authoritative). */
  activeTabKey?: string;
  /** Called only after a panel is confirmed genuinely closed. */
  onPanelClose?: (tabKey: string) => void;
  /** Focus/URL seam for Phase E; `origin` avoids feedback loops. */
  onActivePanelChange?: (tabKey: string | undefined, origin: DockviewOrigin) => void;
  /** localStorage key override (tests). */
  storageKey?: string;
  /** Receives the imperative focus handle once the Dockview API is ready. */
  handleRef?: MutableRefObject<DockviewWorkspaceHandle | null>;
  /** Fired once the imperative handle is populated. */
  onHandleReady?: () => void;
  /** Host identity of this Dockview instance (the workspace context key). */
  contextKey?: string;
  /** Reports the imperative handle on create and `null` on dispose. */
  onHandleChange?: (handle: DockviewWorkspaceHandle | null) => void;
  /** Wait for authoritative workspace preferences before starting. */
  waitForHydration?: boolean;
  /** Wait for the canonical key set to settle before starting. */
  waitForKeys?: boolean;
}

/** Host the production Dockview workspace with registered chat panels. */
export function DockviewWorkspace({
  openTabKeys: openTabKeysProp,
  activeTabKey,
  onPanelClose,
  onActivePanelChange,
  storageKey,
  handleRef,
  onHandleReady,
  contextKey,
  onHandleChange,
  waitForHydration,
  waitForKeys,
}: DockviewWorkspaceProps) {
  const controllerRef = useRef<DockviewController | null>(null);
  const apiRef = useRef<DockviewApi | null>(null);
  const startedRef = useRef(false);
  const canonicalKeys = useCanonicalOpenTabKeys();

  const hydration = usePreferencesStore((s) => s.hydration);
  const snapshot = usePreferencesStore((s) => s.snapshot);

  const defaultTabComponent = useMemo(() => createDockviewChatTab(), []);
  const rightHeaderActionsComponent = useMemo(
    () => (contextKey ? createDockviewHeaderActions(contextKey) : undefined),
    [contextKey],
  );

  const openTabKeys = openTabKeysProp ?? canonicalKeys;

  const openTabKeysRef = useRef(openTabKeys);
  openTabKeysRef.current = openTabKeys;
  const onPanelCloseRef = useRef(onPanelClose);
  onPanelCloseRef.current = onPanelClose;
  const onActivePanelChangeRef = useRef(onActivePanelChange);
  onActivePanelChangeRef.current = onActivePanelChange;
  const storageKeyRef = useRef(storageKey);
  storageKeyRef.current = storageKey;
  const activeTabKeyRef = useRef(activeTabKey);
  activeTabKeyRef.current = activeTabKey;
  const onHandleChangeRef = useRef(onHandleChange);
  onHandleChangeRef.current = onHandleChange;
  const onHandleReadyRef = useRef(onHandleReady);
  onHandleReadyRef.current = onHandleReady;

  const maybeStart = useCallback(() => {
    if (startedRef.current) return;
    const controller = controllerRef.current;
    if (!controller) return;
    const prefs = usePreferencesStore.getState();
    if (
      (waitForHydration || openTabKeysProp === undefined) &&
      (prefs.hydration !== "ready" || !prefs.snapshot)
    ) {
      return;
    }
    if (waitForKeys === false) return;
    startedRef.current = true;
    controller.setOpenTabKeys(openTabKeysRef.current);
    controller.start();
    const handle: DockviewWorkspaceHandle = {
      focusOrOpen: (tabKey) => controller.focusOrOpen(tabKey),
      orderedTabKeys: () => {
        const api = apiRef.current;
        if (!api) return [];
        return api.groups.flatMap((group) => group.panels.map((panel) => panelTabKey(panel)));
      },
    };
    if (handleRef) {
      handleRef.current = handle;
    }
    onHandleChangeRef.current?.(handle);
    onHandleReadyRef.current?.();
    const initial = activeTabKeyRef.current;
    if (initial) controller.focusOrOpen(initial);
  }, [openTabKeysProp, waitForHydration, waitForKeys, handleRef]);

  const onReady = useCallback(
    (event: DockviewReadyEvent) => {
      apiRef.current = event.api;
      const controller = new DockviewController({
        api: toControllerApi(event.api),
        openTabKeys: openTabKeysRef.current,
        onPanelClose: (tabKey) => {
          if (isDraftKey(tabKey)) {
            useContextTabsStore.getState().discardDraftById(tabKey.slice("draft:".length));
          } else if (tabKey === `chat:${NEW_DRAFT_TAB_ID}` && contextKey) {
            useContextTabsStore.getState().discardDraft(contextKey);
          }
          const handler = onPanelCloseRef.current;
          if (handler) handler(tabKey);
          else useChatTabsStore.getState().close(tabKey);
        },
        onActivePanelChange: (tabKey, origin) => {
          const parsed = tabKey ? parseTabKey(tabKey) : null;
          if (parsed?.kind === "chat" && parsed.ref !== NEW_DRAFT_TAB_ID) {
            activateHistoryConversation(parsed.ref);
          }
          if (tabKey) {
            const panel = event.api.panels.find((p) => panelTabKey(p) === tabKey);
            if (panel) registerPanelCanonicalKey(panel.id, tabKey, contextKey);
            if (origin === "user" || tabKey === activeTabKeyRef.current) {
              activateWorkspacePanel(tabKey);
            }
          }
          onActivePanelChangeRef.current?.(tabKey, origin);
        },
        persist: (layout) => saveLayout(layout, storageKeyRef.current),
        restore: () =>
          contextKey
            ? loadScopedLayout(
                storageKeyRef.current ?? DOCKVIEW_LAYOUT_STORAGE_KEY,
                openTabKeysRef.current,
              )
            : loadLayout(storageKeyRef.current, openTabKeysRef.current),
        debounceMs: DOCKVIEW_LAYOUT_PERSIST_DEBOUNCE_MS,
      });
      controllerRef.current = controller;
      maybeStart();
    },
    [maybeStart, contextKey],
  );

  useEffect(() => {
    if (!activeTabKey) return;
    const panel = apiRef.current?.panels.find((p) => panelTabKey(p) === activeTabKey);
    if (panel) registerPanelCanonicalKey(panel.id, activeTabKey, contextKey);
    activateWorkspacePanel(activeTabKey);
  }, [activeTabKey, contextKey]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `hydration` and `snapshot` re-trigger `maybeStart`, which reads the store at call time.
  useEffect(() => {
    maybeStart();
  }, [hydration, snapshot, maybeStart]);

  useEffect(() => {
    if (!startedRef.current) return;
    controllerRef.current?.setOpenTabKeys(openTabKeys);
  }, [openTabKeys]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: openTabKeys re-triggers active-panel convergence after reconciliation settles.
  useEffect(() => {
    if (!startedRef.current) return;
    if (activeTabKey) {
      const key = activeTabKey;
      queueMicrotask(() => {
        queueMicrotask(() => controllerRef.current?.focusOrOpen(key));
      });
    }
  }, [openTabKeys, activeTabKey]);

  useEffect(() => {
    return () => {
      controllerRef.current?.dispose();
      controllerRef.current = null;
      apiRef.current = null;
      startedRef.current = false;
      if (handleRef) handleRef.current = null;
      onHandleChangeRef.current?.(null);
    };
  }, [handleRef]);

  return (
    <div
      className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden"
      data-testid="dockview-workspace"
    >
      <div className="relative min-h-0 min-w-0 flex-1">
        {hydration === "error" && !snapshot && openTabKeysProp === undefined ? (
          <div data-testid="workspace-hydration-error" role="status">
            {WORKSPACE_HYDRATION_ERROR}
          </div>
        ) : (
          <>
            <DockviewReact
              theme={tbaiTheme}
              components={COMPONENTS}
              defaultTabComponent={defaultTabComponent}
              rightHeaderActionsComponent={rightHeaderActionsComponent}
              getTabContextMenuItems={() => [
                "close",
                "closeOthers",
                "closeLeft",
                "closeRight",
                "closeAll",
              ]}
              onReady={onReady}
            />
            {waitForKeys === false && !startedRef.current ? (
              <div
                data-testid="workspace-keys-pending"
                role="status"
                className="pointer-events-none absolute inset-x-0 top-0 z-10 bg-muted/80 px-3 py-1 text-xs text-muted-foreground"
              >
                {WORKSPACE_KEYS_PENDING}
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
