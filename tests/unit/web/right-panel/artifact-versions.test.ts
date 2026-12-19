/**
 * Artifact version rules (P4a-4) on the real right-panel store.
 *
 * Proven here:
 *  - a fence pops out as a NEW artifact by default (ref-derived tab identity);
 *  - Update is explicit: it appends to the ACTIVE artifact tab only;
 *  - the same ref is deduped (selected, never stored twice);
 *  - the version list is bounded to MAX_ARTIFACT_VERSIONS, oldest pruned first,
 *    with the selection following the newest version;
 *  - a Browser tab, an empty scope or an unknown scope is never a target.
 *
 * Pure store tests - no DOM, no resolver.
 */
import { beforeEach, describe, expect, it } from "bun:test";
import type { WorkspaceRef } from "@shared/workspaceRef";
import {
  MAX_ARTIFACT_VERSIONS,
  useRightPanelStore,
  type ArtifactRef,
  type ArtifactTabRecord,
} from "@web/features/right-panel/state/rightPanelStore";

const projectA: WorkspaceRef = { kind: "project", folderId: "folder-a" };
const projectB: WorkspaceRef = { kind: "project", folderId: "folder-b" };

function ref(conversationId: string, messageId: string, partId: string): ArtifactRef {
  return { conversationId, messageId, partId };
}

const refA = ref("conv-1", "msg-1", "0:0");
const refB = ref("conv-1", "msg-1", "0:1");
const refC = ref("conv-1", "msg-2", "0:0");

function bucket(scope: WorkspaceRef) {
  const key =
    scope.kind === "project" ? `project:${scope.folderId}` : `conversation:${scope.conversationId}`;
  return useRightPanelStore.getState().scopes[key];
}

function artifactTab(scope: WorkspaceRef, tabId: string): ArtifactTabRecord {
  const tab = bucket(scope)?.tabs.find((entry) => entry.id === tabId);
  if (tab?.kind !== "artifact") throw new Error(`missing artifact tab ${tabId}`);
  return tab;
}

beforeEach(() => {
  useRightPanelStore.setState({ scopes: {}, pinnedScopeRef: null });
});

describe("new artifact by default", () => {
  it("opens one tab per fence ref and reuses the tab of the same ref", () => {
    const store = () => useRightPanelStore.getState();
    const first = store().openArtifactTab(projectA, refA);
    const second = store().openArtifactTab(projectA, refB);
    expect(first).not.toBe(second);
    expect(bucket(projectA)?.tabs).toHaveLength(2);
    expect(artifactTab(projectA, first).versions).toEqual([refA]);
    expect(artifactTab(projectA, second).versions).toEqual([refB]);

    // Pop out again on the same fence: dedupe by ref-derived tab identity.
    const again = store().openArtifactTab(projectA, refA);
    expect(again).toBe(first);
    expect(bucket(projectA)?.tabs).toHaveLength(2);
  });

  it("keeps a second scope's identical ref in its own bucket", () => {
    useRightPanelStore.getState().openArtifactTab(projectA, refA);
    useRightPanelStore.getState().openArtifactTab(projectB, refA);
    expect(bucket(projectA)?.tabs).toHaveLength(1);
    expect(bucket(projectB)?.tabs).toHaveLength(1);
  });
});

describe("update current artifact", () => {
  it("appends to the ACTIVE artifact tab, not the first or the newest", () => {
    const store = () => useRightPanelStore.getState();
    const first = store().openArtifactTab(projectA, refA);
    const second = store().openArtifactTab(projectA, refB);
    // The second open made itself active.
    expect(bucket(projectA)?.activeTabId).toBe(second);

    expect(store().appendVersionToActiveArtifact(projectA, refC)).toBe(true);

    expect(artifactTab(projectA, second).versions).toEqual([refB, refC]);
    expect(artifactTab(projectA, second).selectedVersionIndex).toBe(1);
    expect(artifactTab(projectA, first).versions).toEqual([refA]);
  });

  it("dedupes an existing ref and selects it instead of appending", () => {
    const store = () => useRightPanelStore.getState();
    const id = store().openArtifactTab(projectA, refA);
    store().appendVersionToActiveArtifact(projectA, refB);
    expect(artifactTab(projectA, id).versions).toEqual([refA, refB]);
    expect(artifactTab(projectA, id).selectedVersionIndex).toBe(1);

    expect(store().appendVersionToActiveArtifact(projectA, refA)).toBe(true);
    expect(artifactTab(projectA, id).versions).toEqual([refA, refB]);
    expect(artifactTab(projectA, id).selectedVersionIndex).toBe(0);
  });

  it("bounds versions to the max, pruning the oldest first", () => {
    const store = () => useRightPanelStore.getState();
    const id = store().openArtifactTab(projectA, refA);
    const extra = MAX_ARTIFACT_VERSIONS + 2;
    const added: ArtifactRef[] = [];
    for (let index = 0; index < extra; index += 1) {
      const next = ref("conv-1", "msg-1", `1:${index}`);
      added.push(next);
      expect(store().appendVersionToActiveArtifact(projectA, next)).toBe(true);
    }

    const tab = artifactTab(projectA, id);
    expect(tab.versions).toHaveLength(MAX_ARTIFACT_VERSIONS);
    // refA plus the first two appends were pruned (oldest first).
    expect(tab.versions[0]).toEqual(added[2]!);
    expect(tab.versions[tab.versions.length - 1]).toEqual(added[added.length - 1]!);
    // The selection stays on the version just appended.
    expect(tab.selectedVersionIndex).toBe(MAX_ARTIFACT_VERSIONS - 1);
  });

  it("refuses a Browser tab, an empty scope and an unknown scope", () => {
    const store = () => useRightPanelStore.getState();
    store().openBrowserTab(projectA, { url: "https://a.example/" });
    expect(store().appendVersionToActiveArtifact(projectA, refA)).toBe(false);
    expect(bucket(projectA)?.tabs).toHaveLength(1);

    expect(store().appendVersionToActiveArtifact(projectB, refA)).toBe(false);
    expect(bucket(projectB)).toBeUndefined();
  });

  it("refuses when the active artifact tab was closed (neighbour is a browser tab)", () => {
    const store = () => useRightPanelStore.getState();
    const artifact = store().openArtifactTab(projectA, refA);
    store().openBrowserTab(projectA, { url: "https://a.example/" });
    store().closeTab(projectA, artifact);
    expect(store().appendVersionToActiveArtifact(projectA, refB)).toBe(false);
  });
});
