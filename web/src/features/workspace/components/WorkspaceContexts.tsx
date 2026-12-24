/**
 * Multi-context host of the Dockview workspace.
 *
 * One Dockview layout per top-level workspace context (each project, and ONE
 * `Chats` context holding every standalone chat plus its draft), all mounted
 * for as long as their chats/drafts are open. Only the displayed context is
 * visible; the others stay parked with `visibility: hidden` + `inert` so their
 * runtimes, streams and drafts keep living (never React 19 `<Activity>` around a
 * live chat layout - it sets `display: none` and tears the streams down).
 *
 * Chat panels never migrate between contexts mid-session: a chat is placed in
 * one context on first sight and stays there (the conversation workspace is
 * per-conversation server state; changing it is R2g). That is what makes the
 * no-remount guarantee hold across context switches.
 *
 * Each context owns its own draft identity, its own active key and its own
 * window-scoped persisted layout. The mirror of the top strip's selection is
 * window-local (`contextTabsStore`); shared tab membership stays authoritative
 * for which chats are open at all.
 */
import { useEffect, useMemo, useRef, type MutableRefObject } from "react";
import type { DockviewOrigin } from "dockview-react";
import { usePreferencesStore } from "../../preferences/state/preferencesStore";
import { useWelcomeEngineStore } from "../../chat/state/welcomeEngine";
import { originWindowId } from "../../../lib/window-id";
import {
  NEW_DRAFT_TAB_ID,
  chatKey,
  parseTabKey,
  useChatTabsStore,
  visibleTabs,
} from "../../chat/state/chatTabs";
import { useContextTabsStore } from "../state/contextTabsStore";
import { useOpenChatProbes } from "../state/useOpenChatProbes";
import {
  CHATS_CONTEXT,
  contextForConversation,
  deriveDisplayedContext,
  registerContextTabOrderProvider,
  unregisterContextTabOrderProvider,
} from "../state/workspaceContext";
import { scopedLayoutKey } from "../state/layoutPersistence";
import { recordDisplayedDraftPick, restoreDraftPick } from "../state/draftEngineSync";
import { WorkspaceContextProvider } from "../state/workspaceContextProvider";
import { DockviewWorkspace, type DockviewWorkspaceHandle } from "./DockviewWorkspace";

export interface WorkspaceContextsProps {
  /** Shared focus handle: always points at the DISPLAYED context's Dockview. */
  handleRef: MutableRefObject<DockviewWorkspaceHandle | null>;
  /** Forwarded for the displayed context only. */
  onActivePanelChange: (tabKey: string | undefined, origin: DockviewOrigin) => void;
  /** Converge a deep link once the displayed context's handle exists. */
  onHandleReady: () => void;
  /** Called after a real panel close (AppShell owns the canonical close). */
  onPanelClose: (tabKey: string) => void;
}

/** One parked-or-displayed Dockview context. */
function ContextHost({
  contextKey,
  active,
  openTabKeys,
  activeTabKey,
  storageKey,
  onPanelClose,
  onActivePanelChange,
  onHandleChange,
  onHandleReady,
  keysSettled,
}: {
  contextKey: string;
  active: boolean;
  openTabKeys: readonly string[];
  activeTabKey: string | undefined;
  storageKey: string;
  onPanelClose: (tabKey: string) => void;
  onActivePanelChange: (tabKey: string | undefined, origin: DockviewOrigin) => void;
  onHandleChange: (handle: DockviewWorkspaceHandle | null) => void;
  onHandleReady: () => void;
  keysSettled: boolean;
}) {
  return (
    <div
      className={`absolute inset-0 ${active ? "visible" : "invisible"}`}
      data-testid={`workspace-context-${contextKey}`}
      data-context={contextKey}
      data-active={active ? "true" : "false"}
      aria-hidden={!active}
      inert={!active}
    >
      <WorkspaceContextProvider contextKey={contextKey}>
        <DockviewWorkspace
          contextKey={contextKey}
          openTabKeys={openTabKeys}
          activeTabKey={activeTabKey}
          storageKey={storageKey}
          waitForHydration
          waitForKeys={keysSettled}
          onPanelClose={onPanelClose}
          onActivePanelChange={onActivePanelChange}
          onHandleChange={onHandleChange}
          onHandleReady={onHandleReady}
        />
      </WorkspaceContextProvider>
    </div>
  );
}

export function WorkspaceContexts({
  handleRef,
  onActivePanelChange,
  onHandleReady,
  onPanelClose,
}: WorkspaceContextsProps) {
  const localActiveKey = useChatTabsStore((s) => s.localActiveKey);
  const hasLocalDraft = useChatTabsStore((s) => s.hasLocalDraft);
  const detachedRefs = useChatTabsStore((s) => s.detachedRefs);
  const sharedTabs = usePreferencesStore((s) => s.snapshot?.sharedTabs);
  const preferencesReady = usePreferencesStore((s) => s.hydration === "ready");

  const activeContextId = useContextTabsStore((s) => s.activeContextId);
  const openContextIds = useContextTabsStore((s) => s.openContextIds);
  const chatContextById = useContextTabsStore((s) => s.chatContextById);
  const draftsByContext = useContextTabsStore((s) => s.draftsByContext);
  const lastChatByContext = useContextTabsStore((s) => s.lastChatByContext);
  const placeChat = useContextTabsStore((s) => s.placeChat);
  const forgetChat = useContextTabsStore((s) => s.forgetChat);
  const setActiveContext = useContextTabsStore((s) => s.setActiveContext);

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
  const probes = useOpenChatProbes(openRefs).probes;

  // Every open chat is either placed or CONFIRMED absent: the allowlist is then
  // complete enough to restore a saved layout against. `exists` without a
  // placement is not settled - the placement effect has not run yet, and
  // starting now would restore against a partial allowlist. `unknown` is
  // uncertainty, never an authoritative absence.
  const keysSettled = useMemo(
    () =>
      openRefs.every((ref) => {
        if (chatContextById[ref] !== undefined) return true;
        return probes[ref]?.status === "gone";
      }),
    [openRefs, chatContextById, probes],
  );

  const activeRef = useMemo(() => {
    const parsed = localActiveKey ? parseTabKey(localActiveKey) : null;
    return parsed && parsed.ref !== NEW_DRAFT_TAB_ID ? parsed.ref : null;
  }, [localActiveKey]);
  const activeProbe = activeRef ? probes[activeRef] : undefined;
  // A pending project click does NOT switch the displayed context: the active
  // conversation (or the stored selection) owns it until the pending target
  // resolves and navigates. The strip shows the pending tab as busy only.
  const displayedContext = deriveDisplayedContext(activeProbe, activeContextId);

  // Keep the window-local mirror equal to the derived display, and let the
  // draft flag describe the displayed context (legacy strip + draft hosts).
  useEffect(() => {
    if (activeContextId !== displayedContext) setActiveContext(displayedContext);
    useChatTabsStore.getState().syncDisplayedDraft();
  }, [activeContextId, displayedContext, setActiveContext]);

  // Sticky placement: a chat enters exactly one context the first time it is
  // seen with a known row, and is never migrated afterwards.
  useEffect(() => {
    for (const ref of openRefs) {
      if (chatContextById[ref]) continue;
      const probe = probes[ref];
      if (probe?.status !== "exists") continue;
      placeChat(ref, contextForConversation(probe.data));
    }
  }, [openRefs, probes, chatContextById, placeChat]);

  // Placement is window-local bookkeeping: drop entries for chats that are
  // genuinely no longer open. Guarded by ready preferences so a pending
  // snapshot (empty shared tabs) never wipes every placement.
  useEffect(() => {
    if (!preferencesReady) return;
    const open = new Set(openRefs);
    for (const ref of Object.keys(chatContextById)) {
      if (!open.has(ref)) forgetChat(ref);
    }
  }, [preferencesReady, openRefs, chatContextById, forgetChat]);

  // A materialized draft host is only valid while its conversation is open.
  // Closing the conversation from anywhere else (legacy strip, another
  // window, shared close) must dispose the aliased host and its record - before
  // a reload would resurrect it from the persisted draft record. `seen` avoids
  // the race where the delayed shared open has not added the conversation yet.
  const seenMaterializedRef = useRef(new Set<string>());
  useEffect(() => {
    if (!preferencesReady) return;
    const open = new Set(openRefs);
    const seen = seenMaterializedRef.current;
    const finished: string[] = [];
    for (const [context, draft] of Object.entries(draftsByContext)) {
      const conversationId = draft.materializedKey;
      if (!conversationId) continue;
      if (open.has(conversationId)) {
        seen.add(conversationId);
        continue;
      }
      if (!seen.has(conversationId)) continue;
      finished.push(context);
      seen.delete(conversationId);
    }
    if (finished.length === 0) return;
    for (const context of finished) useContextTabsStore.getState().discardDraft(context);
  }, [preferencesReady, openRefs, draftsByContext]);

  // Keep the draft PICK per context: the picker store is shared UI, but the
  // engine/model a context's draft was configured with is restored on switch
  // and recorded back whenever it changes. `setState` deliberately bypasses the
  // store actions: a context switch is window-local and must not write shared
  // preferences.
  useEffect(() => {
    if (useContextTabsStore.getState().draftsByContext[displayedContext]) {
      restoreDraftPick(displayedContext);
    }
  }, [displayedContext]);
  useEffect(() => {
    return useWelcomeEngineStore.subscribe(() => {
      recordDisplayedDraftPick(displayedRef.current);
    });
  }, []);

  /** Open chat keys per context, in strip order. Unknown rows wait - never guessed. */
  const chatsByContext = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const tab of openTabs) {
      if (tab.ref === NEW_DRAFT_TAB_ID) continue;
      const context = chatContextById[tab.ref];
      if (!context) continue;
      const list = map.get(context) ?? [];
      list.push(tab.key);
      map.set(context, list);
    }
    return map;
  }, [openTabs, chatContextById]);

  const mountedContexts = useMemo(() => {
    const set = new Set<string>();
    // Standalone chats and the standalone draft always have a home.
    set.add(CHATS_CONTEXT);
    for (const context of chatsByContext.keys()) set.add(context);
    for (const [context, draft] of Object.entries(draftsByContext)) {
      if (draft) set.add(context);
    }
    set.add(displayedContext);
    for (const context of openContextIds) set.add(context);
    return [...set];
  }, [chatsByContext, draftsByContext, displayedContext, openContextIds]);

  const handlesRef = useRef(new Map<string, DockviewWorkspaceHandle>());
  const displayedRef = useRef(displayedContext);
  displayedRef.current = displayedContext;

  // The single focus controller always talks to the displayed context's handle.
  useEffect(() => {
    handleRef.current = handlesRef.current.get(displayedContext) ?? null;
    // A context switch can address a chat the target layout already has
    // active, in which case Dockview fires no change event: re-drive focus.
    onHandleReady();
  }, [displayedContext, handleRef, onHandleReady]);

  const handleChangeFor = (context: string) => (handle: DockviewWorkspaceHandle | null) => {
    if (handle) {
      handlesRef.current.set(context, handle);
      // Live Dockview order provider for keyboard cycling (no duplicated state).
      registerContextTabOrderProvider(context, () => handle.orderedTabKeys());
    } else {
      handlesRef.current.delete(context);
      unregisterContextTabOrderProvider(context);
    }
    if (displayedRef.current === context) {
      handleRef.current = handle;
      if (handle) onHandleReady();
    }
  };

  // Stable per-context props: a new array identity on every render would make
  // the Dockview reconciliation effect run on every render for no reason.
  const hostConfigs = useMemo(() => {
    return mountedContexts.map((context) => {
      const draft = draftsByContext[context];
      // The draft panel is the single host for the conversation it materialized:
      // the canonical id is represented by `chat:new` (alias), never twice.
      const keys = (chatsByContext.get(context) ?? []).filter((key) => {
        if (!draft?.materializedKey) return true;
        const parsed = parseTabKey(key);
        // Only a CHAT materialization is hosted by the draft panel. An agent
        // (OpenCode) draft hands off to its own OpenCode panel, so its tab is
        // never suppressed here.
        if (parsed?.kind !== "chat") return true;
        return parsed.ref !== draft.materializedKey;
      });
      if (draft) keys.unshift(chatKey(NEW_DRAFT_TAB_ID));
      let active: string | undefined;
      if (context === displayedContext && localActiveKey) {
        active = localActiveKey;
      } else {
        const remembered = lastChatByContext[context];
        // Only a chat actually placed in THIS context may be its active panel.
        const tab = remembered
          ? openTabs.find(
              (entry) => entry.ref === remembered && chatContextById[entry.ref] === context,
            )
          : undefined;
        active = tab?.key ?? (draftsByContext[context] ? chatKey(NEW_DRAFT_TAB_ID) : keys[0]);
      }
      return { context, keys, active, storageKey: scopedLayoutKey(originWindowId, context) };
    });
  }, [
    mountedContexts,
    chatsByContext,
    draftsByContext,
    lastChatByContext,
    chatContextById,
    displayedContext,
    localActiveKey,
    openTabs,
  ]);

  const panelChangeFor =
    (context: string) => (tabKey: string | undefined, origin: DockviewOrigin) => {
      if (tabKey) {
        const parsed = parseTabKey(tabKey);
        if (parsed && parsed.ref !== NEW_DRAFT_TAB_ID) {
          // Remember per context; never touch the window selection from a parked one.
          useContextTabsStore.getState().rememberChat(context, parsed.ref);
        }
      }
      if (context !== displayedRef.current) return;
      onActivePanelChange(tabKey, origin);
    };

  return (
    <>
      {hostConfigs.map((config) => (
        <ContextHost
          key={config.context}
          contextKey={config.context}
          active={config.context === displayedContext}
          openTabKeys={config.keys}
          activeTabKey={config.active}
          storageKey={config.storageKey}
          keysSettled={keysSettled}
          onPanelClose={onPanelClose}
          onActivePanelChange={panelChangeFor(config.context)}
          onHandleChange={handleChangeFor(config.context)}
          onHandleReady={() => {
            if (displayedRef.current === config.context) onHandleReady();
          }}
        />
      ))}
    </>
  );
}
