/**
 * Frontend `WorkspaceRef` guards and stable keys: the browser half of the
 * shared identity contract (`src/shared/workspaceRef.ts`). Paths never appear
 * here - a ref is an ID pair.
 */
import { describe, expect, it } from "bun:test";
import {
  normalizeBrowserUrl,
  parseWorkspaceRef,
  parseWorkspaceRefKey,
  workspaceRefFromConversation,
  workspaceRefKey,
} from "@web/features/right-panel/state/scopeRef";

describe("parseWorkspaceRef", () => {
  it("accepts exactly the two identity shapes", () => {
    expect(parseWorkspaceRef({ kind: "project", folderId: "f1" })).toEqual({
      kind: "project",
      folderId: "f1",
    });
    expect(parseWorkspaceRef({ kind: "conversation", conversationId: "c1" })).toEqual({
      kind: "conversation",
      conversationId: "c1",
    });
  });

  it("rejects paths, missing ids, empty ids and unknown kinds", () => {
    for (const bad of [
      null,
      "project:f1",
      { kind: "project" },
      { kind: "project", folderId: "" },
      { kind: "project", folderId: 42 },
      { kind: "conversation" },
      { kind: "conversation", conversationId: "" },
      { kind: "global" },
      { path: "D:/secret" },
    ]) {
      expect(parseWorkspaceRef(bad)).toBeNull();
    }
  });

  it("drops unknown extra fields rather than carrying them", () => {
    expect(parseWorkspaceRef({ kind: "project", folderId: "f1", path: "D:/secret" })).toEqual({
      kind: "project",
      folderId: "f1",
    });
  });
});

describe("scope keys", () => {
  it("round-trips both ref kinds", () => {
    for (const ref of [
      { kind: "project", folderId: "f1" } as const,
      { kind: "conversation", conversationId: "c1" } as const,
    ]) {
      const key = workspaceRefKey(ref);
      expect(parseWorkspaceRefKey(key)).toEqual(ref);
    }
    expect(workspaceRefKey({ kind: "project", folderId: "f1" })).toBe("project:f1");
    expect(workspaceRefKey({ kind: "conversation", conversationId: "c1" })).toBe("conversation:c1");
  });

  it("rejects an unknown or empty key", () => {
    for (const bad of ["", "global", "project:", "conversation:", "folder:f1"]) {
      expect(parseWorkspaceRefKey(bad)).toBeNull();
    }
  });
});

describe("workspaceRefFromConversation", () => {
  it("mirrors the server rule: project chats share their folder, others are themselves", () => {
    expect(
      workspaceRefFromConversation("c1", { workspaceMode: "project", workspaceFolderId: "f1" }),
    ).toEqual({ kind: "project", folderId: "f1" });
    expect(
      workspaceRefFromConversation("c1", { workspaceMode: "simple", workspaceFolderId: "f1" }),
    ).toEqual({ kind: "conversation", conversationId: "c1" });
  });

  it("degrades a project-mode row without a folder to its own conversation identity", () => {
    // The server reports this as conversation_missing; the client must never
    // invent a project (or a global bucket) for it.
    expect(
      workspaceRefFromConversation("c1", { workspaceMode: "project", workspaceFolderId: null }),
    ).toEqual({ kind: "conversation", conversationId: "c1" });
  });
});

describe("normalizeBrowserUrl", () => {
  it("normalizes http(s) identity", () => {
    expect(normalizeBrowserUrl("http://Example.com:80/path")).toBe("http://example.com/path");
    expect(normalizeBrowserUrl("https://example.com")).toBe("https://example.com/");
    expect(normalizeBrowserUrl("  https://example.com/a?b=1  ")).toBe("https://example.com/a?b=1");
  });

  it("refuses every non-http(s) or unparseable URL", () => {
    for (const bad of [
      "",
      "   ",
      "example.com",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html,<b>x</b>",
      "mailto:a@b.com",
      "ftp://example.com",
    ]) {
      expect(normalizeBrowserUrl(bad)).toBeNull();
    }
  });
});
