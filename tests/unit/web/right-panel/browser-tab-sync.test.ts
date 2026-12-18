/**
 * Native Browser tab mirroring: reconcile by stable target id, add agent
 * tabs, drop natively closed ones, preserve sibling Artifact tabs, never
 * create state for an unknown scope, and keep the lazy blank tab.
 *
 * Pure store tests - no DOM. The native tab list is the same structural shape
 * a relay `tabs` message carries.
 */
import { beforeEach, describe, expect, it } from "bun:test";
import type { WorkspaceRef } from "@shared/workspaceRef";
import {
  isBrowserTabLive,
  parsePersistedRightPanel,
  useRightPanelStore,
  type BrowserTabRecord,
  type NativeBrowserTab,
} from "@web/features/right-panel/state/rightPanelStore";

const projectA: WorkspaceRef = { kind: "project", folderId: "folder-a" };

function bucket(scope: WorkspaceRef) {
  const key =
    scope.kind === "project" ? `project:${scope.folderId}` : `conversation:${scope.conversationId}`;
  return useRightPanelStore.getState().scopes[key];
}

function browserTabs(scope: WorkspaceRef): BrowserTabRecord[] {
  return (bucket(scope)?.tabs ?? []).filter(
    (tab): tab is BrowserTabRecord => tab.kind === "browser",
  );
}

function open(scope: WorkspaceRef, url: string, ref?: string): string {
  const id = useRightPanelStore.getState().openBrowserTab(scope, {
    url,
    ...(ref ? { agentBrowserTabRef: ref } : {}),
  });
  if (!id) throw new Error("test setup: tab was refused");
  return id;
}

function sync(scope: WorkspaceRef, tabs: NativeBrowserTab[]): void {
  useRightPanelStore.getState().syncBrowserTabs(scope, tabs);
}

beforeEach(() => {
  useRightPanelStore.setState({ scopes: {}, pinnedScopeRef: null, artifactView: "visual" });
});

describe("syncBrowserTabs mirrors the live native list", () => {
  it("updates URL, title, owner and the active tab of records matched by target id", () => {
    const first = open(projectA, "https://a.example/", "t-1");
    const second = open(projectA, "https://b.example/", "t-2");

    sync(projectA, [
      {
        targetId: "t-1",
        url: "https://a.example/next",
        title: "Next",
        active: true,
        owner: "user",
      },
      { targetId: "t-2", url: "https://b.example/", title: "B", active: false, owner: "agent" },
    ]);

    const tabs = browserTabs(projectA);
    expect(tabs.map((tab) => tab.id)).toEqual([first, second]);
    expect(tabs[0]).toMatchObject({
      url: "https://a.example/next",
      title: "Next",
      owner: "user",
    });
    expect(tabs[1]).toMatchObject({ owner: "agent" });
    expect(bucket(projectA)?.activeTabId).toBe(first);
  });

  it("adds a native tab the store has never seen (agent-opened) and keeps the blank tab", () => {
    const blank = open(projectA, "");

    sync(projectA, [
      {
        targetId: "t-9",
        url: "https://agent.example/",
        title: "Agent page",
        owner: "agent",
        active: true,
      },
    ]);

    const tabs = bucket(projectA)?.tabs ?? [];
    expect(tabs).toHaveLength(2);
    const added = tabs.find((tab) => tab.kind === "browser" && tab.agentBrowserTabRef === "t-9");
    expect(added).toMatchObject({
      kind: "browser",
      url: "https://agent.example/",
      title: "Agent page",
      owner: "agent",
    });
    // The blank tab has no native identity, so sync never removes or duplicates it.
    expect(tabs.some((tab) => tab.id === blank)).toBe(true);
    expect(bucket(projectA)?.activeTabId).toBe(added?.id);
  });

  it("removes a natively closed tab and moves the active selection to its neighbour", () => {
    const first = open(projectA, "https://a.example/", "t-1");
    open(projectA, "https://b.example/", "t-2");

    sync(projectA, [{ targetId: "t-1", url: "https://a.example/", active: true }]);

    expect(browserTabs(projectA).map((tab) => tab.id)).toEqual([first]);
    expect(bucket(projectA)?.activeTabId).toBe(first);
  });

  it("never touches sibling Artifact tabs, even when every native tab is gone", () => {
    const artifact = useRightPanelStore.getState().openArtifactTab(projectA, {
      conversationId: "conv-1",
      messageId: "msg-1",
      partId: "part-1",
    });
    open(projectA, "https://a.example/", "t-1");

    sync(projectA, []);

    const tabs = bucket(projectA)?.tabs ?? [];
    expect(tabs.map((tab) => tab.kind)).toEqual(["artifact"]);
    expect(tabs[0]?.id).toBe(artifact);
    expect(bucket(projectA)?.activeTabId).toBe(artifact);
  });

  it("is a no-op for a scope with no bucket - sync never invents state", () => {
    const before = useRightPanelStore.getState().scopes;
    sync(projectA, [{ targetId: "t-1", url: "https://a.example/" }]);
    expect(useRightPanelStore.getState().scopes).toBe(before);
  });

  it("adopts a same-URL local placeholder instead of duplicating it", () => {
    const local = open(projectA, "https://a.example/");

    sync(projectA, [
      { targetId: "t-1", url: "https://a.example/", title: "A", active: true, owner: "user" },
    ]);

    const tabs = browserTabs(projectA);
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({ id: local, agentBrowserTabRef: "t-1", title: "A" });
  });

  it("never stores a non-http(s) native URL over the last addressable one", () => {
    open(projectA, "https://a.example/", "t-1");
    sync(projectA, [{ targetId: "t-1", url: "about:blank" }]);
    expect(browserTabs(projectA)[0]?.url).toBe("https://a.example/");
  });

  it("is idempotent for a repeated list (no store churn)", () => {
    open(projectA, "https://a.example/", "t-1");
    const native: NativeBrowserTab[] = [
      { targetId: "t-1", url: "https://a.example/", title: "A", active: true, owner: "user" },
    ];
    sync(projectA, native);
    const afterFirst = useRightPanelStore.getState().scopes;
    sync(projectA, native);
    expect(useRightPanelStore.getState().scopes).toBe(afterFirst);
  });
});

describe("Browser tab hydration and lazy lifecycle", () => {
  it("hydrates a known owner and drops an unknown one", () => {
    const parsed = parsePersistedRightPanel({
      scopes: {
        "project:folder-a": {
          tabs: [
            { id: "workbench:a", kind: "browser", url: "https://a.example", owner: "agent" },
            { id: "workbench:b", kind: "browser", url: "https://b.example", owner: "root" },
          ],
        },
      },
    });
    const tabs = parsed.scopes["project:folder-a"]!.tabs as BrowserTabRecord[];
    expect(tabs[0]?.owner).toBe("agent");
    expect(tabs[1]?.owner).toBeUndefined();
  });

  it("treats a blank tab as not live until it has a URL or a native ref", () => {
    const blank: BrowserTabRecord = { id: "workbench:blank", kind: "browser", url: "" };
    expect(isBrowserTabLive(blank)).toBe(false);
    expect(isBrowserTabLive({ ...blank, url: "https://a.example/" })).toBe(true);
    expect(isBrowserTabLive({ ...blank, agentBrowserTabRef: "t-1" })).toBe(true);
  });
});
