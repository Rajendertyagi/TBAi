import { describe, expect, it } from "bun:test";
import { pickChatsTarget, pickProjectTarget } from "@web/features/workspace/components/ContextTabs";
import type { ConversationItem } from "@web/features/sidebar/hooks/useConversationsList";

const item = (
  remoteId: string,
  workspaceMode: "simple" | "project" | null,
  workspaceFolderId: string | null,
): ConversationItem => ({ remoteId, workspaceMode, workspaceFolderId });

const ITEMS: ConversationItem[] = [
  item("p1-new", "project", "folder-a"),
  item("p1-old", "project", "folder-a"),
  item("p2", "project", "folder-b"),
  item("s1", "simple", "hidden-1"),
  item("s2", "simple", "hidden-2"),
];

describe("context strip selection", () => {
  it("picks the most recent OPEN chat of the selected project", () => {
    const open = new Set(["p2", "p1-old", "s1"]);
    expect(pickProjectTarget(ITEMS, "folder-a", open)?.remoteId).toBe("p1-old");
    expect(pickProjectTarget(ITEMS, "folder-b", open)?.remoteId).toBe("p2");
  });

  it("returns undefined when the project has no open chat", () => {
    expect(pickProjectTarget(ITEMS, "folder-a", new Set(["s1"]))).toBeUndefined();
    expect(pickProjectTarget(ITEMS, "folder-missing", new Set())).toBeUndefined();
  });

  it("picks the active standalone chat, never a project chat", () => {
    expect(pickChatsTarget(ITEMS, "s2", new Set())?.remoteId).toBe("s2");
    expect(pickChatsTarget(ITEMS, "p1-new", new Set())).toBeUndefined();
    expect(pickChatsTarget(ITEMS, null, new Set())).toBeUndefined();
    expect(pickChatsTarget(ITEMS, "unknown", new Set())).toBeUndefined();
  });

  it("falls back to the most recent OPEN standalone chat when the active key is a draft", () => {
    expect(pickChatsTarget(ITEMS, null, new Set(["s2"]))?.remoteId).toBe("s2");
    expect(pickChatsTarget(ITEMS, "p1-new", new Set(["s1"]))?.remoteId).toBe("s1");
    expect(pickChatsTarget(ITEMS, null, new Set(["p2"]))).toBeUndefined();
  });
});
