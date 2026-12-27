/**
 * R2 Package 1 regression suite (H2, H3, H6).
 *
 * Pins the permanent draft identity, per-draft configuration isolation, and
 * native Dockview split-layout restoration invariants:
 *   - Unique `draft:<draftId>` keys across navigation, focus, and close
 *   - Direct and OpenCode materialized draft panels survive `+ New Chat`
 *   - Complete per-draft Direct + OpenCode config isolation (zero shared leaks)
 *   - Native `toJSON()`/`fromJSON()` split-layout restoration of materialized
 *     draft panels whose `id` is `draft:<id>` and `params.tabKey` is canonical
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  agentKey,
  chatKey,
  draftKey,
  isDraftKey,
  parseTabKey,
  urlForTab,
  useChatTabsStore,
} from "@web/features/chat/state/chatTabs";
import { captureDraftSnapshot } from "@web/features/chat/state/materializeDraft";
import { useSettingsStore } from "@web/features/providers/state/providersStore";
import { useWelcomeEngineStore } from "@web/features/chat/state/welcomeEngine";
import {
  resetContextTabsForTests,
  useContextTabsStore,
} from "@web/features/workspace/state/contextTabsStore";
import { CHATS_CONTEXT, projectContext } from "@web/features/workspace/state/workspaceContext";
import {
  loadLayout,
  reconcileLayout,
  saveLayout,
} from "@web/features/workspace/state/layoutPersistence";
import {
  DockviewController,
  type DockviewControllerApi,
  type PanelRef,
} from "@web/features/workspace/dockviewController";

type SerializedDockview = Parameters<typeof saveLayout>[0];
type StorageLike = NonNullable<Parameters<typeof saveLayout>[2]>;

function memoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function makePanel(
  id: string,
  tabKey: string,
  contentType: "direct" | "opencode",
): PanelRef & {
  readonly params: Record<string, unknown>;
  updateParams: (next: Record<string, unknown>) => void;
} {
  let params: Record<string, unknown> = { tabKey, contentType };
  return {
    id,
    get params() {
      return params;
    },
    updateParams(next) {
      params = { ...params, ...next };
    },
  };
}

function createFakeApi(): DockviewControllerApi & {
  panelsList: Array<ReturnType<typeof makePanel>>;
  removedIds: string[];
  addedIds: string[];
  activePanelId: string | undefined;
} {
  const panelsList: Array<ReturnType<typeof makePanel>> = [];
  const removedIds: string[] = [];
  const addedIds: string[] = [];
  let activePanelId: string | undefined;
  return {
    panelsList,
    removedIds,
    addedIds,
    get activePanelId() {
      return activePanelId;
    },
    get panels() {
      return panelsList;
    },
    getPanel: (id) => panelsList.find((p) => p.id === id),
    addPanel: (opts) => {
      const p = makePanel(
        opts.id,
        String(opts.params.tabKey),
        opts.params.contentType as "direct" | "opencode",
      );
      panelsList.push(p);
      addedIds.push(opts.id);
      activePanelId = p.id;
      return p;
    },
    removePanelById: (id) => {
      removedIds.push(id);
      const idx = panelsList.findIndex((p) => p.id === id);
      if (idx >= 0) panelsList.splice(idx, 1);
      if (activePanelId === id) activePanelId = panelsList[0]?.id;
    },
    setActivePanelById: (id) => {
      activePanelId = id;
    },
    toJSON: () => ({}) as SerializedDockview,
    fromJSON: () => {},
    onWillMutateLayout: () => ({ dispose: () => {} }),
    onDidMutateLayout: () => ({ dispose: () => {} }),
    onDidLayoutChange: () => ({ dispose: () => {} }),
    onDidAddPanel: () => ({ dispose: () => {} }),
    onDidRemovePanel: () => ({ dispose: () => {} }),
    onDidMovePanel: () => ({ dispose: () => {} }),
    onDidActivePanelChange: () => ({ dispose: () => {} }),
    onDidLayoutFromJSON: () => ({ dispose: () => {} }),
  };
}

function resetStores(): void {
  resetContextTabsForTests();
  useSettingsStore.getState().revertChatTarget();
  useWelcomeEngineStore.setState({
    engine: "direct",
    agent: "",
    model: "",
    variant: "",
    autoApprove: false,
  });
  useChatTabsStore.setState({
    localActiveKey: undefined,
    hasLocalDraft: false,
    detachedRefs: {},
    membershipFailures: {},
    suppressedDelayedAdds: {},
  });
}

describe("R2 Package 1 regressions (H2, H3, H6)", () => {
  beforeEach(resetStores);
  afterEach(resetStores);

  it("gives every draft a unique draft:<id> identity across navigation, focus, and close", () => {
    const alpha = projectContext("alpha");
    const beta = projectContext("beta");
    const dAlpha = useContextTabsStore.getState().ensureDraft(alpha);
    const dBeta = useContextTabsStore.getState().ensureDraft(beta);

    const kAlpha = draftKey(dAlpha.draftId);
    const kBeta = draftKey(dBeta.draftId);
    expect(kAlpha).not.toBe(kBeta);
    expect(isDraftKey(kAlpha)).toBe(true);
    expect(parseTabKey(kAlpha)).toEqual({ kind: "draft", ref: dAlpha.draftId });
    expect(urlForTab({ key: kAlpha, kind: "draft", ref: dAlpha.draftId })).toBe("/chat/new");

    useChatTabsStore.getState().presentDraft(dAlpha.draftId);
    expect(useChatTabsStore.getState().localActiveKey).toBe(kAlpha);
    expect(useChatTabsStore.getState().hasLocalDraft).toBe(true);

    // Closing Alpha's draft discards only Alpha's record; Beta's draft stays intact.
    useContextTabsStore.getState().discardDraftById(dAlpha.draftId);
    expect(useContextTabsStore.getState().draftsByContext[alpha]).toBeUndefined();
    expect(useContextTabsStore.getState().draftsByContext[beta]?.draftId).toBe(dBeta.draftId);
  });

  it("H2: keeps both Direct and OpenCode materialized draft panels mounted when + New Chat opens", () => {
    const api = createFakeApi();
    const d1 = draftKey("d-direct");
    const d2 = draftKey("d-opencode");
    const d3 = draftKey("d-fresh");

    const controller = new DockviewController({
      api,
      openTabKeys: [d1, d2],
      restore: () => null,
      persist: () => {},
      onPanelClose: () => {},
      scheduleMicrotask: (fn) => fn(),
    });
    controller.start();
    expect(api.panelsList.map((p) => p.id)).toEqual([d1, d2]);

    // Materialize d1 as Direct and d2 as OpenCode in place via updateParameters().
    api.panelsList[0]!.updateParams({ tabKey: chatKey("conv-direct-1"), contentType: "direct" });
    api.panelsList[1]!.updateParams({ tabKey: agentKey("conv-oc-1"), contentType: "opencode" });

    // User clicks + New Chat -> opens d3 beside the two live materialized panels.
    controller.setOpenTabKeys([d3, chatKey("conv-direct-1"), agentKey("conv-oc-1")]);

    // Neither materialized panel was removed or recreated; d3 was simply added.
    expect(api.removedIds).toEqual([]);
    expect(api.panelsList.map((p) => p.id)).toEqual([d1, d2, d3]);
    expect(api.panelsList.map((p) => p.params?.tabKey)).toEqual([
      chatKey("conv-direct-1"),
      agentKey("conv-oc-1"),
      d3,
    ]);
    controller.dispose();
  });

  it("H3: isolates complete Direct + OpenCode config per draft with zero global state leakage", () => {
    const alpha = projectContext("alpha");
    const beta = projectContext("beta");
    const dAlpha = useContextTabsStore.getState().ensureDraft(alpha);
    const dBeta = useContextTabsStore.getState().ensureDraft(beta);
    const dChats = useContextTabsStore.getState().ensureDraft(CHATS_CONTEXT);

    useContextTabsStore.getState().patchDraftPick(dAlpha.draftId, {
      engine: "direct",
      providerId: "prov-alpha",
      modelId: "model-alpha",
      reasoningLevel: "high",
    });
    useContextTabsStore.getState().patchDraftPick(dBeta.draftId, {
      engine: "opencode",
      agent: "architect",
      model: "anthropic/claude-sonnet",
      variant: "max",
      autoApprove: true,
    });
    useContextTabsStore.getState().patchDraftPick(dChats.draftId, {
      engine: "direct",
      providerId: "prov-chats",
      modelId: "model-chats",
      reasoningLevel: "low",
    });

    // Mutate legacy global stores to prove they have zero effect on any draft snapshot.
    useSettingsStore.getState().selectChatTarget("prov-global-poison", "model-global-poison");
    useSettingsStore.getState().setSelectedReasoningLevel("medium");
    useWelcomeEngineStore.setState({
      engine: "opencode",
      agent: "global-poison",
      model: "global/poison",
      variant: "poison",
      autoApprove: true,
    });

    const snapAlpha = captureDraftSnapshot(alpha, dAlpha.draftId);
    const snapBeta = captureDraftSnapshot(beta, dBeta.draftId);
    const snapChats = captureDraftSnapshot(CHATS_CONTEXT, dChats.draftId);

    expect(snapAlpha).toMatchObject({
      engine: "direct",
      providerId: "prov-alpha",
      modelId: "model-alpha",
      reasoningLevel: "high",
      workspaceMode: "project",
      workspaceFolderId: "alpha",
      opencodeAgent: null,
      opencodeModel: null,
      opencodeAutoApprove: false,
    });
    expect(snapBeta).toMatchObject({
      engine: "opencode",
      providerId: null,
      modelId: null,
      reasoningLevel: null,
      workspaceMode: "project",
      workspaceFolderId: "beta",
      opencodeAgent: "architect",
      opencodeModel: "anthropic/claude-sonnet",
      opencodeVariant: "max",
      opencodeAutoApprove: true,
    });
    expect(snapChats).toMatchObject({
      engine: "direct",
      providerId: "prov-chats",
      modelId: "model-chats",
      reasoningLevel: "low",
      workspaceMode: "simple",
      workspaceFolderId: null,
    });
  });

  it("H6: restores split-group geometry for materialized draft panels on reload via params.tabKey", () => {
    const storage = memoryStorage();
    const layout: SerializedDockview = {
      grid: {
        root: {
          type: "branch",
          data: [
            {
              type: "leaf",
              size: 600,
              data: { views: ["draft:d-1"], activeView: "draft:d-1", id: "group-left" },
            },
            {
              type: "leaf",
              size: 400,
              data: {
                views: ["draft:d-2", "chat:closed"],
                activeView: "draft:d-2",
                id: "group-right",
              },
            },
          ],
          size: 1000,
        },
        width: 1000,
        height: 700,
        orientation: "HORIZONTAL" as SerializedDockview["grid"]["orientation"],
      },
      panels: {
        "draft:d-1": {
          id: "draft:d-1",
          contentComponent: "direct",
          params: { tabKey: "chat:conv-direct-9", contentType: "direct" },
        },
        "draft:d-2": {
          id: "draft:d-2",
          contentComponent: "direct",
          params: { tabKey: "agent:conv-oc-9", contentType: "opencode" },
        },
        "chat:closed": {
          id: "chat:closed",
          contentComponent: "direct",
          params: { tabKey: "chat:closed", contentType: "direct" },
        },
      },
      activeGroup: "group-left",
    };

    saveLayout(layout, "tbai:dockview:test-h6", storage);

    // Reload: both materialized conversations are open; `chat:closed` is not.
    const restored = loadLayout(
      "tbai:dockview:test-h6",
      ["chat:conv-direct-9", "agent:conv-oc-9"],
      storage,
    );
    expect(restored).not.toBeNull();
    expect(Object.keys(restored!.panels)).toEqual(["draft:d-1", "draft:d-2"]);
    expect(restored!.panels["draft:d-1"]?.params).toEqual({
      tabKey: "chat:conv-direct-9",
      contentType: "direct",
    });
    expect(restored!.panels["draft:d-2"]?.params).toEqual({
      tabKey: "agent:conv-oc-9",
      contentType: "opencode",
    });
    // Both split leaves and their sizes survived intact, while `chat:closed` was pruned.
    const leaves = (
      restored!.grid.root as { data: Array<{ size: number; data: { views: string[] } }> }
    ).data;
    expect(leaves).toHaveLength(2);
    expect(leaves[0]!.size).toBe(600);
    expect(leaves[0]!.data.views).toEqual(["draft:d-1"]);
    expect(leaves[1]!.size).toBe(400);
    expect(leaves[1]!.data.views).toEqual(["draft:d-2"]);

    // Closing conv-oc-9 prunes its panel from the split layout on the next restore.
    const afterClose = reconcileLayout(restored!, ["chat:conv-direct-9"]);
    expect(afterClose).not.toBeNull();
    expect(Object.keys(afterClose!.panels)).toEqual(["draft:d-1"]);
  });
});
