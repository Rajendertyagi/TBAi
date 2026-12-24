"use client";

/**
 * Production Dockview workspace (Phase 2 core + Phase E application integration).
 *
 * This is a thin React adapter: it hosts `DockviewReact`, adapts the real
 * `DockviewApi` to the controller's structural surface, and wires persistence
 * and canonical-close defaults. All event handling, relocation detection,
 * definitive close confirmation, reconciliation and persistence gating live in
 * `dockviewController.ts`, which is driven by behavioral tests with a fake API.
 *
 * Dockview owns spatial layout only. Canonical identity stays in `chatTabs`;
 * panel ids are canonical tab keys and params carry only `{ tabKey,
 * contentType }`. In Phase E this component is mounted once at AppShell level
 * as the persistent chat surface and exposes an imperative focus handle so the
 * single route/focus controller can converge `localActiveKey` with Dockview.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type FunctionComponent,
  type MutableRefObject,
} from "react";
import { useShallow } from "zustand/react/shallow";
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
import { DockviewController, type DockviewControllerApi } from "../dockviewController";
import {
  DOCKVIEW_LAYOUT_PERSIST_DEBOUNCE_MS,
  DOCKVIEW_LAYOUT_STORAGE_KEY,
  loadLayout,
  loadScopedLayout,
  saveLayout,
} from "../state/layoutPersistence";
import { DirectPanel } from "./DirectPanel";
import { OpenCodePanel } from "./OpenCodePanel";
import { createDraftAlias, DRAFT_PANEL_ID, type DraftAlias } from "../draftAlias";
import {
  NEW_DRAFT_TAB_ID,
  parseTabKey,
  useChatTabsStore,
  visibleTabs,
} from "../../chat/state/chatTabs";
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
   * in tab order within each group), mapped through the draft alias. This is
   * the sole visual tab-order authority for keyboard cycling.
   */
  orderedTabKeys(): string[];
}

export interface DockviewWorkspaceProps {
  /**
   * Override the canonical open tab keys (tests/harnesses). When omitted they
   * are derived from chatTabs + shared membership. Drafts are included: the
   * single `chat:new` panel hosts `DraftChatHost`, which owns first-send
   * materialization.
   */
  openTabKeys?: readonly string[];
  /** Window-level active tab key (URL-authoritative). Drives the draft alias. */
  activeTabKey?: string;
  /** Called only after a panel is confirmed genuinely closed. */
  onPanelClose?: (tabKey: string) => void;
  /** Focus/URL seam for Phase E; `origin` avoids feedback loops. */
  onActivePanelChange?: (tabKey: string | undefined, origin: DockviewOrigin) => void;
  /** localStorage key override (tests). */
  storageKey?: string;
  /** Receives the imperative focus handle once the Dockview API is ready. */
  handleRef?: MutableRefObject<DockviewWorkspaceHandle | null>;
  /**
   * Fired once the imperative handle is populated. The focus controller uses
   * this to re-drive focus for a deep link whose `localActiveKey` was set
   * before Dockview became ready (otherwise the one-shot effect skips focus).
   */
  onHandleReady?: () => void;
  /**
   * Host identity of this Dockview instance (the workspace context key). It
   * scopes the activation alias map - every context has its own `chat:new`
   * panel - and is absent for legacy single-workspace mounts.
   */
  contextKey?: string;
  /**
   * Reports the imperative handle when it is created and `null` when this host
   * is disposed. The multi-context shell uses it to point the single focus
   * controller at the displayed context's handle.
   */
  onHandleChange?: (handle: DockviewWorkspaceHandle | null) => void;
  /**
   * Wait for authoritative workspace preferences before starting, even when
   * `openTabKeys` is supplied. The multi-context shell always supplies keys but
   * must not restore layouts against a not-yet-hydrated membership.
   */
  waitForHydration?: boolean;
  /**
   * Wait for the canonical key set to settle before starting, even when
   * `openTabKeys` is supplied. The multi-context shell always supplies keys but
   * must not restore layouts against a context placement that is still being
   * probed (a restart has no session-scoped placement, and restoring against a
   * partial allowlist would drop panels and their saved geometry).
   */
  waitForKeys?: boolean;
}

/** Adapt the real `DockviewApi` to the controller's minimal structural surface. */
function toControllerApi(api: DockviewApi): DockviewControllerApi {
  return {
    get panels() {
      return api.panels;
    },
    getPanel: (id) => api.getPanel(id),
    addPanel: (options) => api.addPanel(options),
    removePanelById: (id) => {
      const panel = api.getPanel(id);
      if (panel) api.removePanel(panel);
    },
    setActivePanelById: (id) => {
      const panel = api.getPanel(id);
      // `panel.api.setActive()` fires onDidActivePanelChange with origin 'api',
      // which the focus controller ignores — no URL/focus feedback loop.
      if (panel) panel.api.setActive();
    },
    toJSON: () => api.toJSON(),
    fromJSON: (data, options) => api.fromJSON(data, options),
    onDidMovePanel: (listener) => api.onDidMovePanel(listener),
    onWillMutateLayout: (listener) => api.onWillMutateLayout(listener),
    onDidMutateLayout: (listener) => api.onDidMutateLayout(listener),
    onDidAddPanel: (listener) => api.onDidAddPanel(listener),
    onDidRemovePanel: (listener) => api.onDidRemovePanel(listener),
    onDidLayoutChange: (listener) => api.onDidLayoutChange(listener),
    onDidLayoutFromJSON: (listener) => api.onDidLayoutFromJSON(listener),
    onDidActivePanelChange: (listener) => api.onDidActivePanelChange(listener),
  };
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

  // Explicit subscriptions: `useCanonicalOpenTabKeys()` reads `snapshot.sharedTabs`
  // but NOT `hydration`. Without these, the startup effect below would not
  // re-render when authoritative preferences finish hydrating.
  const hydration = usePreferencesStore((s) => s.hydration);
  const snapshot = usePreferencesStore((s) => s.snapshot);

  // Draft materialization keeps the SAME panel (and therefore the same live
  // runtime) across first send. The alias state machine maps the materialized
  // `chat:<id>` back to the stable `chat:new` panel id. `observeActiveKey` is
  // idempotent under StrictMode double-render.
  const aliasRef = useRef<DraftAlias | null>(null);
  if (!aliasRef.current) aliasRef.current = createDraftAlias();
  const alias = aliasRef.current;
  // In a multi-context host the draft record is authoritative: a parked
  // context's draft can materialize while it is not displayed, and a reset
  // draft must drop the mapping. Only CHAT materializations alias to
  // `chat:new` - an OpenCode draft hands off to its own agent panel. The legacy
  // single-workspace host keeps the active-key observation.
  //
  // The record stores the raw conversation id; the alias speaks TAB KEYS, so
  // the mapping is converted at exactly this boundary (`chat:<id>`).
  const contextDraft = useContextTabsStore((s) =>
    contextKey ? s.draftsByContext[contextKey] : undefined,
  );
  const chatMaterializedKey =
    contextDraft?.materializedKey && contextDraft.engine !== "opencode"
      ? `chat:${contextDraft.materializedKey}`
      : null;
  if (contextKey) alias.bindMaterialized(chatMaterializedKey);
  else alias.observeActiveKey(activeTabKey);

  const panelIdFor = useCallback((key: string) => alias.panelIdFor(key), [alias]);
  const canonicalKeyFor = useCallback((panelId: string) => alias.canonicalKeyFor(panelId), [alias]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: contextDraftMaterializedKey is not read in the body on purpose - the alias's materialized mapping is internal mutable state, not a React value, so this is the re-trigger that makes the memo recompute after materialization.
  const openTabKeys = useMemo(() => {
    const keys = openTabKeysProp ?? canonicalKeys;
    return keys.map(panelIdFor);
  }, [openTabKeysProp, canonicalKeys, panelIdFor, chatMaterializedKey]);

  // Latest values without re-creating the controller on every render.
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
  // Callbacks live in refs: a fresh closure from the parent must never re-run
  // the disposal effect below (which would tear down the started controller).
  const onHandleChangeRef = useRef(onHandleChange);
  onHandleChangeRef.current = onHandleChange;
  const onHandleReadyRef = useRef(onHandleReady);
  onHandleReadyRef.current = onHandleReady;

  /**
   * Start the controller exactly once, and only once the authoritative open-tab
   * allowlist is known. With an explicit `openTabKeys` prop (tests/harnesses) the
   * allowlist is already authoritative, so no hydration gate applies. Otherwise
   * `hydration` must be "ready" with a snapshot: starting earlier would restore
   * a saved layout against an empty/stale allowlist and drop live panels.
   *
   * Reads the store at call time (not via a dep) so the callback stays stable
   * while still observing the latest hydration state.
   */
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
    // A partial key set would restore a layout with panels pruned away.
    if (waitForKeys === false) return;
    startedRef.current = true;
    // Refresh keys BEFORE start so restoration uses the authoritative allowlist.
    controller.setOpenTabKeys(openTabKeysRef.current);
    controller.start();
    // Expose the handle only AFTER start: a focus call arriving at onHandleReady
    // must see the restored layout, not an empty one.
    const handle: DockviewWorkspaceHandle = {
      focusOrOpen: (tabKey) => controller.focusOrOpen(panelIdFor(tabKey)),
      orderedTabKeys: () => {
        const api = apiRef.current;
        if (!api) return [];
        return api.groups.flatMap((group) =>
          group.panels.map((panel) => canonicalKeyFor(panel.id)),
        );
      },
    };
    if (handleRef) {
      handleRef.current = handle;
    }
    onHandleChangeRef.current?.(handle);
    onHandleReadyRef.current?.();
    // A deep link may have set localActiveKey before the Dockview API existed.
    // Converge the restored layout onto that selection after restoration.
    const initial = activeTabKeyRef.current;
    if (initial) controller.focusOrOpen(panelIdFor(initial));
  }, [openTabKeysProp, waitForHydration, waitForKeys, handleRef, panelIdFor, canonicalKeyFor]);

  const onReady = useCallback(
    (event: DockviewReadyEvent) => {
      apiRef.current = event.api;
      const controller = new DockviewController({
        api: toControllerApi(event.api),
        openTabKeys: openTabKeysRef.current,
        // The draft alias can change without a React value change; the
        // controller resolves the panel id at the point of use so a stale
        // pushed key array can never mount a second panel for one chat.
        mapPanelKey: (key) => alias.panelIdFor(key),
        onPanelClose: (panelId) => {
          // M1: canonicalize before applying close semantics. After first-send
          // materialization the live panel id is still `chat:new`, but the
          // canonical conversation is `chat:<id>`. Closing the aliased panel
          // must take the shared-close path for that conversation, not merely
          // clear draft-local state.
          const canonicalKey = canonicalKeyFor(panelId);
          if (panelId === DRAFT_PANEL_ID) {
            // A genuine close ends the draft identity: drop the alias and the
            // owning record so reconciliation cannot re-create the panel it
            // just closed (the record would otherwise keep `chat:new` desired).
            alias.clear();
            if (contextKey) useContextTabsStore.getState().discardDraft(contextKey);
          }
          const handler = onPanelCloseRef.current;
          if (handler) handler(canonicalKey);
          else useChatTabsStore.getState().close(canonicalKey);
        },
        onActivePanelChange: (panelId, origin) => {
          const canonicalKey = canonicalKeyFor(panelId ?? "");
          // A conversation becoming the active Dockview panel is a genuine new
          // user visit for history recovery — including API-driven focus from
          // route navigation and Chat Threads, not just user tab clicks. This
          // is activation, NOT visibility: split layouts keep several panels
          // visible, but only the activated one is a visit. Repeated focus of
          // the already-active conversation is a no-op in the activation store.
          const parsed = parseTabKey(canonicalKey);
          // Direct history recovery stays chat-only and unchanged. Workspace
          // runtime activation is a separate contract and covers BOTH engines;
          // the helper itself ignores the draft tab and malformed keys.
          if (parsed?.kind === "chat" && parsed.ref !== NEW_DRAFT_TAB_ID) {
            activateHistoryConversation(parsed.ref);
          }
          // Remember the panel-id -> canonical-key mapping so a materialized
          // draft's unmount disposes `chat:<id>`, not the immutable `chat:new`.
          if (panelId) registerPanelCanonicalKey(panelId, canonicalKey, contextKey);
          // Only intentional focus starts a runtime. A user click is always
          // intentional; programmatic focus is intentional only when it matches
          // the window-level active key (deep link / route / Chat Threads).
          // dockview-core makes every added panel active with origin 'api', so
          // transient activations during startup/reconciliation carry a
          // non-intended key here and must stay dormant. The activeTabKey effect
          // below is the safety net for an already-active intended panel.
          if (origin === "user" || canonicalKey === activeTabKeyRef.current) {
            activateWorkspacePanel(canonicalKey);
          }
          onActivePanelChangeRef.current?.(canonicalKey, origin);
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
      // Defer start/handle exposure to the hydration-aware gate. `onReady` only
      // constructs the controller; `maybeStart` owns the load-bearing order:
      // setOpenTabKeys → start → handle → onHandleReady → deep-link focus.
      maybeStart();
    },
    [canonicalKeyFor, alias, maybeStart, contextKey],
  );

  // Activate the window-level selected panel on initial restore, deep-link
  // convergence and route navigation. `onActivePanelChange` above covers user
  // clicks and API focus, but can miss a selection whose panel is already active
  // (no Dockview event) — notably first-send draft materialization, where the
  // `chat:new` panel stays active while the canonical key becomes `chat:<id>`.
  // Register the mapping here too so that transition's later disposal resolves
  // the materialized key. Repeated activation of a started panel is a no-op.
  useEffect(() => {
    if (!activeTabKey) return;
    registerPanelCanonicalKey(panelIdFor(activeTabKey), activeTabKey, contextKey);
    activateWorkspacePanel(activeTabKey);
  }, [activeTabKey, panelIdFor, contextKey]);

  // Reactive startup gate. `hydration`/`snapshot` are explicit subscriptions so
  // this effect re-runs when authoritative preferences arrive. `maybeStart` is
  // stable and no-ops once started, so repeated renders cannot double-start.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `hydration` and `snapshot` are not read in the body on purpose - they are the re-triggers. `maybeStart` reads the store at call time, so without them the effect would never re-run when authoritative preferences finish hydrating.
  useEffect(() => {
    maybeStart();
  }, [hydration, snapshot, maybeStart]);

  // Push the canonical key set after EVERY render.
  //
  // The mapping depends on the draft alias's mutable state, which React cannot
  // see as a dependency, and passive effects from an earlier commit can run
  // after a newer render - an older `setOpenTabKeys` can therefore overwrite a
  // newer mapping (observed as a second panel for a just-materialized chat).
  // Re-pushing the latest value every render makes the last writer always the
  // newest state; reconciliation is idempotent when nothing changed.
  useEffect(() => {
    if (!startedRef.current) return;
    controllerRef.current?.setOpenTabKeys(openTabKeys);
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: openTabKeys is not read in the body on purpose - it is the re-trigger that re-asserts the active key after reconciliation settles.
  useEffect(() => {
    if (!startedRef.current) return;
    // Reconciliation adds panels in a microtask; Dockview makes the last added
    // panel active. Re-assert the canonical active key AFTER that settles so a
    // deep link to A is not overridden by a shared tab B added afterwards.
    if (activeTabKey) {
      const key = activeTabKey;
      queueMicrotask(() => {
        queueMicrotask(() => controllerRef.current?.focusOrOpen(panelIdFor(key)));
      });
    }
  }, [openTabKeys, activeTabKey, panelIdFor]);

  // Draft identity transitions on the `chat:new` panel:
  //  - a NEWLY materialized draft: any rival panel mounted for the same
  //    conversation (opened by a focus/reconcile before the alias bound it) is
  //    a duplicate runtime; remove it - the draft panel is the one host.
  //  - a RESET draft (record replaced after a send): the old host must become a
  //    genuinely fresh draft runtime.
  // Materialization itself keeps the panel (and its runtime) mounted. Legacy
  // single-workspace hosts detect the reset from the active key.
  const previousMaterializedRef = useRef<string | null>(chatMaterializedKey);
  useEffect(() => {
    const previous = previousMaterializedRef.current;
    previousMaterializedRef.current = chatMaterializedKey;
    if (!contextKey) return;
    if (previous && !chatMaterializedKey) {
      controllerRef.current?.replacePanel(DRAFT_PANEL_ID);
    } else if (!previous && chatMaterializedKey) {
      controllerRef.current?.replacePanel(chatMaterializedKey);
    }
  }, [chatMaterializedKey, contextKey]);

  useEffect(() => {
    if (contextKey) return;
    if (activeTabKey === DRAFT_PANEL_ID && alias.materializedKey) {
      alias.clear();
      controllerRef.current?.replacePanel(DRAFT_PANEL_ID);
    }
  }, [activeTabKey, alias, contextKey]);

  useEffect(() => {
    return () => {
      controllerRef.current?.dispose();
      controllerRef.current = null;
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
            {/* Never conditionally unmount a mounted Dockview: it owns live
                runtimes. The pending notice is an overlay; only the START is
                gated (maybeStart). */}
            <DockviewReact
              theme={tbaiTheme}
              components={COMPONENTS}
              // The Dockview tab bar is the ONLY lower chat navigation. Its
              // supported context menu carries the close operations the retired
              // legacy strip had; each close flows through the controller to
              // shared membership (and draft disposal).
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

/** Derive canonical open tab keys from chatTabs + shared membership (drafts included). */
function useCanonicalOpenTabKeys(): string[] {
  const tabState = useChatTabsStore(
    useShallow((s) => ({
      localActiveKey: s.localActiveKey,
      hasLocalDraft: s.hasLocalDraft,
      detachedRefs: s.detachedRefs,
    })),
  );
  const sharedTabs = usePreferencesStore((s) => s.snapshot?.sharedTabs);
  return useMemo(
    () => visibleTabs({ ...tabState, sharedTabs: sharedTabs ?? [] }).map((t) => t.key),
    [tabState, sharedTabs],
  );
}
