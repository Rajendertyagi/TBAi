/**
 * Right-panel workbench store: strict persisted-schema validation, v1 -> v2
 * artifact migration, per-tab view isolation, per-scope isolation, tab
 * identity/dedupe, pin vs follow and confirmed-only pruning.
 *
 * Pure store tests - no DOM. Persistence validation is exercised through the
 * exported parser (the same one `migrate`/`merge` use), so a corrupt payload's
 * verdict is the real one, not a re-implementation.
 */
import { beforeEach, describe, expect, it } from "bun:test";
import type { WorkspaceRef } from "@shared/workspaceRef";
import {
  artifactTabId,
  defaultPersistedRightPanel,
  parsePersistedRightPanel,
  persistedRightPanel,
  RIGHT_PANEL_STORE_VERSION,
  useRightPanelStore,
  type ArtifactRef,
  type ArtifactTabRecord,
  type BrowserTabRecord,
} from "@web/features/right-panel/state/rightPanelStore";
import { openWorkbenchContent } from "@web/features/right-panel/state/workbenchContent";
import { useDesktopLayout } from "@web/features/desktop/state/desktopLayout";
import { RIGHT_PANEL_DEFAULT_WIDTH } from "@web/lib/window-chrome";

const projectA: WorkspaceRef = { kind: "project", folderId: "folder-a" };
const projectB: WorkspaceRef = { kind: "project", folderId: "folder-b" };
const chat1: WorkspaceRef = { kind: "conversation", conversationId: "conv-1" };
const chat2: WorkspaceRef = { kind: "conversation", conversationId: "conv-2" };

const refA: ArtifactRef = { conversationId: "conv-1", messageId: "msg-1", partId: "0:0" };
const refB: ArtifactRef = { conversationId: "conv-1", messageId: "msg-1", partId: "0:1" };
const refC: ArtifactRef = { conversationId: "conv-2", messageId: "msg-2", partId: "0:0" };

function bucket(scope: WorkspaceRef) {
  const key =
    scope.kind === "project" ? `project:${scope.folderId}` : `conversation:${scope.conversationId}`;
  return useRightPanelStore.getState().scopes[key];
}

function artifactTab(scope: WorkspaceRef, tabId: string): ArtifactTabRecord | undefined {
  const tab = bucket(scope)?.tabs.find((entry) => entry.id === tabId);
  return tab?.kind === "artifact" ? tab : undefined;
}

/** Parse artifact tabs of one bucket and return the survivors. */
function parseArtifactTabs(tabs: unknown[]): ArtifactTabRecord[] {
  const parsed = parsePersistedRightPanel({
    scopes: { "project:folder-a": { tabs } },
  });
  return (parsed.scopes["project:folder-a"]?.tabs ?? []) as ArtifactTabRecord[];
}

/** A well-formed persisted v2 artifact record. */
function persistedArtifact(overrides: Record<string, unknown> = {}) {
  return {
    id: "artifact:one",
    kind: "artifact",
    artifactId: "artifact:one",
    versions: [refA],
    selectedVersionIndex: 0,
    view: "preview",
    viewportPreset: "fit",
    ...overrides,
  };
}

beforeEach(() => {
  useRightPanelStore.setState({ scopes: {}, pinnedScopeRef: null });
  useDesktopLayout.setState({
    rightPanelVisible: false,
    rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
    narrowPriority: "sidebar",
  });
});

describe("persisted right-panel payload is validated strictly", () => {
  it("declares the persisted schema version 2", () => {
    expect(RIGHT_PANEL_STORE_VERSION).toBe(2);
  });

  it("resets a non-object payload to the empty default", () => {
    for (const bad of [null, undefined, "nope", 42, true, ["x"]]) {
      expect(parsePersistedRightPanel(bad)).toEqual(defaultPersistedRightPanel());
    }
  });

  it("resets when scopes is not an object", () => {
    expect(parsePersistedRightPanel({ scopes: "nope" })).toEqual(defaultPersistedRightPanel());
    expect(parsePersistedRightPanel({ scopes: [] })).toEqual(defaultPersistedRightPanel());
  });

  it("never resurrects the retired global artifactView field", () => {
    const parsed = parsePersistedRightPanel({ artifactView: "code" });
    expect(parsed).toEqual({ scopes: {}, pinnedScopeRef: null });
    expect(parsed).not.toHaveProperty("artifactView");
  });

  it("drops foreign scope keys instead of trusting them", () => {
    const parsed = parsePersistedRightPanel({
      scopes: {
        "project:folder-a": { tabs: [], activeTabId: null },
        "not-a-scope": { tabs: [{ id: "x", kind: "browser", url: "https://a.example" }] },
        "project:": { tabs: [] },
      },
    });
    expect(Object.keys(parsed.scopes)).toEqual(["project:folder-a"]);
  });

  it("drops malformed tabs and keeps their valid siblings", () => {
    const parsed = parsePersistedRightPanel({
      scopes: {
        "project:folder-a": {
          activeTabId: "workbench:ok",
          tabs: [
            { id: "workbench:ok", kind: "browser", url: "https://ok.example", title: "OK" },
            { id: "not-a-workbench-id", kind: "browser", url: "https://bad.example" },
            { id: "workbench:file", kind: "browser", url: 42 },
            { id: "x", kind: "mystery" },
            { kind: "browser", url: "https://missing-id.example" },
          ],
        },
      },
    });
    const tabs = parsed.scopes["project:folder-a"]!.tabs;
    expect(tabs).toHaveLength(1);
    // Hydration stores the normalized URL (`new URL` adds the root path).
    expect(tabs[0]).toMatchObject({ id: "workbench:ok", url: "https://ok.example/" });
  });

  it("drops a persisted browser tab whose url is not http(s) and stores the normalized url", () => {
    const parsed = parsePersistedRightPanel({
      scopes: {
        "project:folder-a": {
          tabs: [
            { id: "workbench:file", kind: "browser", url: "file:///etc/passwd" },
            { id: "workbench:script", kind: "browser", url: "javascript:alert(1)" },
            { id: "workbench:http", kind: "browser", url: "HTTP://Example.com:80/x" },
            { id: "workbench:https", kind: "browser", url: "https://ok.example/path" },
            { id: "workbench:blank", kind: "browser", url: "" },
          ],
        },
      },
    });
    const tabs = parsed.scopes["project:folder-a"]!.tabs;
    // `file:`/`javascript:` never hydrate; a valid URL hydrates normalized.
    expect(tabs.map((tab) => tab.id)).toEqual([
      "workbench:http",
      "workbench:https",
      "workbench:blank",
    ]);
    expect(tabs[0]).toMatchObject({ kind: "browser", url: "http://example.com/x" });
    expect(tabs[1]).toMatchObject({ kind: "browser", url: "https://ok.example/path" });
    expect(tabs[2]).toMatchObject({ kind: "browser", url: "" });
  });

  it("drops a malformed v2 artifact record instead of coercing it", () => {
    // Unknown view / preset (including the retired v1 `visual`).
    expect(parseArtifactTabs([persistedArtifact({ view: "visual" })])).toHaveLength(0);
    expect(parseArtifactTabs([persistedArtifact({ view: "bogus" })])).toHaveLength(0);
    expect(parseArtifactTabs([persistedArtifact({ viewportPreset: "mobile" })])).toHaveLength(0);
    // Empty or malformed versions.
    expect(parseArtifactTabs([persistedArtifact({ versions: [] })])).toHaveLength(0);
    expect(parseArtifactTabs([persistedArtifact({ versions: "nope" })])).toHaveLength(0);
    expect(
      parseArtifactTabs([persistedArtifact({ versions: [{ conversationId: "conv-1" }] })]),
    ).toHaveLength(0);
    // One bad version drops the whole record: skipping it would shift the
    // selected index onto a different version.
    expect(
      parseArtifactTabs([persistedArtifact({ versions: [refA, { messageId: "x" }] })]),
    ).toHaveLength(0);
    // selectedVersionIndex must be an integer inside the version range.
    expect(parseArtifactTabs([persistedArtifact({ selectedVersionIndex: 1 })])).toHaveLength(0);
    expect(parseArtifactTabs([persistedArtifact({ selectedVersionIndex: -1 })])).toHaveLength(0);
    expect(parseArtifactTabs([persistedArtifact({ selectedVersionIndex: 0.5 })])).toHaveLength(0);
    expect(parseArtifactTabs([persistedArtifact({ selectedVersionIndex: "0" })])).toHaveLength(0);
    // Identity is required and namespaced.
    expect(parseArtifactTabs([persistedArtifact({ artifactId: "" })])).toHaveLength(0);
    expect(parseArtifactTabs([persistedArtifact({ id: 42 })])).toHaveLength(0);
    expect(parseArtifactTabs([persistedArtifact({ id: "workbench:stolen" })])).toHaveLength(0);
    // Unknown keys are dropped, not carried through.
    const [kept] = parseArtifactTabs([persistedArtifact({ extra: "nope" })]);
    expect(kept).toBeDefined();
    expect(kept).not.toHaveProperty("extra");
    // A malformed record never erases its valid sibling.
    expect(
      parseArtifactTabs([persistedArtifact({ view: "bogus" }), persistedArtifact()]),
    ).toHaveLength(1);
  });

  it("drops an invalid pin", () => {
    expect(
      parsePersistedRightPanel({ pinnedScopeRef: { kind: "global" } }).pinnedScopeRef,
    ).toBeNull();
    expect(parsePersistedRightPanel({ pinnedScopeRef: "project:a" }).pinnedScopeRef).toBeNull();
    expect(
      parsePersistedRightPanel({ pinnedScopeRef: { kind: "project", folderId: "folder-a" } })
        .pinnedScopeRef,
    ).toEqual(projectA);
  });
});

describe("v1 -> v2 artifact tab migration", () => {
  it("migrates a v1 artifact tab to a versioned v2 record", () => {
    const parsed = parsePersistedRightPanel({
      scopes: {
        "conversation:conv-1": {
          activeTabId: "artifact:stale",
          tabs: [
            {
              id: "artifact:stale",
              kind: "artifact",
              artifactRef: refA,
              title: "Chart",
            },
          ],
        },
      },
      artifactView: "visual",
    });
    const [tab] = parsed.scopes["conversation:conv-1"]!.tabs as ArtifactTabRecord[];
    expect(tab).toMatchObject({
      id: artifactTabId(refA),
      artifactId: artifactTabId(refA),
      versions: [refA],
      selectedVersionIndex: 0,
      view: "preview",
      viewportPreset: "fit",
      title: "Chart",
    });
    // The dangling persisted active id falls back to the first real tab.
    expect(parsed.scopes["conversation:conv-1"]!.activeTabId).toBe(tab!.id);
  });

  it("maps the retired global view: visual -> preview, code -> code, unknown -> preview", () => {
    const viewOf = (artifactView: unknown): string => {
      const parsed = parsePersistedRightPanel({
        artifactView,
        scopes: {
          "project:folder-a": {
            tabs: [{ id: "artifact:x", kind: "artifact", artifactRef: refA }],
          },
        },
      });
      return (parsed.scopes["project:folder-a"]!.tabs[0] as ArtifactTabRecord).view;
    };
    expect(viewOf("visual")).toBe("preview");
    expect(viewOf("code")).toBe("code");
    expect(viewOf("bogus")).toBe("preview");
    expect(viewOf(undefined)).toBe("preview");
  });

  it("never lets the retired global view override a v2 tab's own view", () => {
    const parsed = parsePersistedRightPanel({
      artifactView: "code",
      scopes: {
        "project:folder-a": {
          tabs: [persistedArtifact({ view: "split", viewportPreset: "tablet" })],
        },
      },
    });
    expect(parsed.scopes["project:folder-a"]!.tabs[0]).toMatchObject({
      view: "split",
      viewportPreset: "tablet",
    });
  });
});

describe("per-tab artifact view state", () => {
  it("isolates view and preset across two tabs and two scopes", () => {
    const a = useRightPanelStore.getState().openArtifactTab(projectA, refA);
    const b = useRightPanelStore.getState().openArtifactTab(projectA, refB);
    const c = useRightPanelStore.getState().openArtifactTab(chat2, refC);

    expect(artifactTab(projectA, a)).toMatchObject({ view: "preview", viewportPreset: "fit" });

    useRightPanelStore.getState().setArtifactView(projectA, a, "code");
    useRightPanelStore.getState().setViewportPreset(projectA, b, "phone");

    // The two tabs of one scope keep their own view state...
    expect(artifactTab(projectA, a)).toMatchObject({ view: "code", viewportPreset: "fit" });
    expect(artifactTab(projectA, b)).toMatchObject({ view: "preview", viewportPreset: "phone" });
    // ...and another scope is untouched by both writes.
    expect(artifactTab(chat2, c)).toMatchObject({ view: "preview", viewportPreset: "fit" });

    useRightPanelStore.getState().setArtifactView(chat2, c, "split");
    expect(artifactTab(chat2, c)?.view).toBe("split");
    expect(artifactTab(projectA, a)?.view).toBe("code");
  });

  it("ignores an unknown tab id, a browser tab and an unknown scope", () => {
    const artifact = useRightPanelStore.getState().openArtifactTab(projectA, refA);
    const browser = useRightPanelStore
      .getState()
      .openBrowserTab(projectA, { url: "https://a.example/" })!;
    const before = useRightPanelStore.getState().scopes;

    useRightPanelStore.getState().setArtifactView(projectA, "artifact:missing", "code");
    useRightPanelStore.getState().setArtifactView(projectA, browser, "code");
    useRightPanelStore.getState().setViewportPreset(projectB, artifact, "phone");
    useRightPanelStore.getState().setViewportPreset(projectA, browser, "phone");

    expect(useRightPanelStore.getState().scopes).toBe(before);
  });

  it("reuses the open artifact tab and keeps its view state", () => {
    const first = useRightPanelStore.getState().openArtifactTab(projectA, refA);
    useRightPanelStore.getState().setArtifactView(projectA, first, "split");
    const again = useRightPanelStore.getState().openArtifactTab(projectA, refA);
    expect(again).toBe(first);
    expect(bucket(projectA)?.tabs).toHaveLength(1);
    expect(artifactTab(projectA, first)?.view).toBe("split");
  });
});

describe("persistence round trip", () => {
  it("persists only tabs and the pin, and re-parses to the same payload", () => {
    const id = useRightPanelStore.getState().openArtifactTab(projectA, refA);
    useRightPanelStore.getState().setArtifactView(projectA, id, "split");
    useRightPanelStore.getState().setViewportPreset(projectA, id, "tablet");
    useRightPanelStore.getState().pinScope(projectA);

    const partialize = persistedRightPanel(useRightPanelStore.getState());

    expect(partialize).toEqual({
      scopes: useRightPanelStore.getState().scopes,
      pinnedScopeRef: projectA,
    });
    expect(partialize).not.toHaveProperty("artifactView");
    // What was written hydrates back unchanged, view state included.
    expect(parsePersistedRightPanel(partialize)).toEqual(partialize);
  });
});

describe("per-scope buckets", () => {
  it("keeps two projects and two simple chats isolated", () => {
    openWorkbenchContent(projectA, { kind: "browser", url: "https://a.example/" });
    openWorkbenchContent(projectB, { kind: "browser", url: "https://b.example/" });
    openWorkbenchContent(chat1, { kind: "browser", url: "https://one.example/" });
    openWorkbenchContent(chat2, { kind: "browser", url: "https://two.example/" });

    const urls = (scope: WorkspaceRef) =>
      bucket(scope)?.tabs.map((tab) => (tab.kind === "browser" ? tab.url : tab.kind));
    expect(urls(projectA)).toEqual(["https://a.example/"]);
    expect(urls(projectB)).toEqual(["https://b.example/"]);
    expect(urls(chat1)).toEqual(["https://one.example/"]);
    expect(urls(chat2)).toEqual(["https://two.example/"]);
  });

  it("reuses a browser tab by normalized URL within a scope", () => {
    const first = openWorkbenchContent(projectA, {
      kind: "browser",
      url: "http://Example.com:80/path",
    });
    const second = openWorkbenchContent(projectA, {
      kind: "browser",
      url: "http://example.com/path",
    });
    expect(second).toBe(first);
    expect(bucket(projectA)?.tabs).toHaveLength(1);
  });

  it("does not reuse across scopes", () => {
    const a = openWorkbenchContent(projectA, { kind: "browser", url: "https://same.example/" });
    const b = openWorkbenchContent(projectB, { kind: "browser", url: "https://same.example/" });
    expect(a).not.toBe(b);
    expect(bucket(projectA)?.tabs).toHaveLength(1);
    expect(bucket(projectB)?.tabs).toHaveLength(1);
  });

  it("honours an explicit new-tab request", () => {
    openWorkbenchContent(projectA, { kind: "browser", url: "https://same.example/" });
    openWorkbenchContent(
      projectA,
      { kind: "browser", url: "https://same.example/" },
      { newTab: true },
    );
    expect(bucket(projectA)?.tabs).toHaveLength(2);
  });

  it("refuses a non-http(s) URL (no file: tab) but allows a blank tab", () => {
    expect(
      openWorkbenchContent(projectA, { kind: "browser", url: "file:///etc/passwd" }),
    ).toBeNull();
    expect(bucket(projectA)).toBeUndefined();
    expect(openWorkbenchContent(projectA, { kind: "browser", url: "" })).not.toBeNull();
    expect(bucket(projectA)?.tabs).toHaveLength(1);
  });

  it("keeps artifact identity bound to its source ref", () => {
    const a = openWorkbenchContent(projectA, {
      kind: "artifact",
      artifactRef: { conversationId: "conv-1", messageId: "msg-1", partId: "part-1" },
    });
    const b = openWorkbenchContent(projectA, {
      kind: "artifact",
      artifactRef: { conversationId: "conv-1", messageId: "msg-1", partId: "part-1" },
    });
    const c = openWorkbenchContent(projectA, {
      kind: "artifact",
      artifactRef: { conversationId: "conv-1", messageId: "msg-1", partId: "part-2" },
    });
    expect(b).toBe(a);
    expect(c).not.toBe(a);
    expect(bucket(projectA)?.tabs).toHaveLength(2);
  });

  it("selects the neighbour when the active tab closes", () => {
    const first = openWorkbenchContent(projectA, { kind: "browser", url: "https://a.example/" })!;
    const second = openWorkbenchContent(projectA, { kind: "browser", url: "https://b.example/" })!;
    expect(bucket(projectA)?.activeTabId).toBe(second);

    useRightPanelStore.getState().closeTab(projectA, second);
    expect(bucket(projectA)?.activeTabId).toBe(first);

    useRightPanelStore.getState().closeTab(projectA, first);
    expect(bucket(projectA)?.activeTabId).toBeNull();
    expect(bucket(projectA)?.tabs).toEqual([]);
  });
});

describe("openWorkbenchContent opens the panel in one click", () => {
  it("sets visibility and takes the narrow-width priority", () => {
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(false);
    expect(useDesktopLayout.getState().narrowPriority).toBe("sidebar");
    openWorkbenchContent(chat1, { kind: "browser", url: "https://one.example/" });
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(true);
    expect(useDesktopLayout.getState().narrowPriority).toBe("workbench");
  });

  it("never retargets a pin", () => {
    useRightPanelStore.getState().pinScope(projectA);
    openWorkbenchContent(projectB, { kind: "browser", url: "https://b.example/" });
    expect(useRightPanelStore.getState().pinnedScopeRef).toEqual(projectA);
    // ...and the content landed in the requested scope, not the pinned one.
    expect(bucket(projectB)?.tabs).toHaveLength(1);
    expect(bucket(projectA)).toBeUndefined();
  });

  it("focuses an existing tab by id and refuses a foreign one", () => {
    const first = openWorkbenchContent(projectA, { kind: "browser", url: "https://a.example/" })!;
    openWorkbenchContent(projectA, { kind: "browser", url: "https://b.example/" });

    expect(openWorkbenchContent(projectA, { kind: "tab", tabId: first })).toBe(first);
    expect(bucket(projectA)?.activeTabId).toBe(first);

    // The tab belongs to project A: project B may not activate it.
    expect(openWorkbenchContent(projectB, { kind: "tab", tabId: first })).toBeNull();
    expect(bucket(projectB)).toBeUndefined();
  });

  it("keeps one record per Agent Browser tab ref", () => {
    const first = openWorkbenchContent(projectA, {
      kind: "browser",
      url: "https://a.example/",
      tabRef: "t1",
    });
    const sameRef = openWorkbenchContent(projectA, {
      kind: "browser",
      url: "https://a.example/",
      tabRef: "t1",
    });
    expect(sameRef).toBe(first);
    const record = bucket(projectA)?.tabs[0] as BrowserTabRecord;
    expect(record.agentBrowserTabRef).toBe("t1");
  });
});

describe("confirmed-only pruning", () => {
  it("removes project scopes absent from a confirmed folder list", () => {
    openWorkbenchContent(projectA, { kind: "browser", url: "https://a.example/" });
    openWorkbenchContent(projectB, { kind: "browser", url: "https://b.example/" });
    openWorkbenchContent(chat1, { kind: "browser", url: "https://one.example/" });

    useRightPanelStore.getState().pruneProjectScopes(["folder-b"]);

    expect(bucket(projectA)).toBeUndefined();
    expect(bucket(projectB)?.tabs).toHaveLength(1);
    // Conversation scopes are not project scopes: never touched here.
    expect(bucket(chat1)?.tabs).toHaveLength(1);
  });

  it("clears a stale project pin but keeps a live one", () => {
    useRightPanelStore.getState().pinScope(projectA);
    useRightPanelStore.getState().pruneProjectScopes(["folder-a"]);
    expect(useRightPanelStore.getState().pinnedScopeRef).toEqual(projectA);

    useRightPanelStore.getState().pruneProjectScopes([]);
    expect(useRightPanelStore.getState().pinnedScopeRef).toBeNull();
  });

  it("removes only the confirmed-gone conversation scope and its pin", () => {
    openWorkbenchContent(projectA, { kind: "browser", url: "https://a.example/" });
    openWorkbenchContent(chat1, { kind: "browser", url: "https://one.example/" });
    openWorkbenchContent(chat2, { kind: "browser", url: "https://two.example/" });
    useRightPanelStore.getState().pinScope(chat1);

    useRightPanelStore.getState().pruneConversationScope("conv-1");

    expect(bucket(chat1)).toBeUndefined();
    expect(bucket(chat2)?.tabs).toHaveLength(1);
    // A project bucket is shared with sibling chats: one conversation's
    // disappearance never closes it.
    expect(bucket(projectA)?.tabs).toHaveLength(1);
    expect(useRightPanelStore.getState().pinnedScopeRef).toBeNull();
  });
});
