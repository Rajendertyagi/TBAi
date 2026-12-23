/**
 * Workspace-context identity helpers: the top strip's context vocabulary.
 *
 * `workspaceMode` is the discriminator, never folder-id nullability - a simple
 * chat also carries a hidden per-chat folder id.
 */
import { describe, expect, it } from "bun:test";
import {
  CHATS_CONTEXT,
  contextForConversation,
  deriveDisplayedContext,
  folderIdOfContext,
  isProjectContext,
  projectContext,
  scopeForContext,
  storedFromContext,
} from "@web/features/workspace/state/workspaceContext";

describe("workspace context identity", () => {
  it("maps project rows to their folder context and everything else to Chats", () => {
    expect(contextForConversation({ workspaceMode: "project", workspaceFolderId: "f1" })).toBe(
      "project:f1",
    );
    expect(contextForConversation({ workspaceMode: "simple", workspaceFolderId: "hidden" })).toBe(
      CHATS_CONTEXT,
    );
    // A project mode without a folder is not a project context.
    expect(contextForConversation({ workspaceMode: "project", workspaceFolderId: null })).toBe(
      CHATS_CONTEXT,
    );
  });

  it("round-trips context keys", () => {
    expect(projectContext("f1")).toBe("project:f1");
    expect(isProjectContext("project:f1")).toBe(true);
    expect(isProjectContext("chats")).toBe(false);
    expect(folderIdOfContext("project:f1")).toBe("f1");
    expect(folderIdOfContext("chats")).toBeNull();
    expect(storedFromContext(CHATS_CONTEXT)).toBeNull();
    expect(storedFromContext("project:f1")).toBe("project:f1");
  });

  it("projects a context to its draft scope", () => {
    expect(scopeForContext("project:f1")).toEqual({ mode: "project", folderId: "f1" });
    expect(scopeForContext(CHATS_CONTEXT)).toEqual({ mode: "simple", folderId: null });
  });

  it("derives the displayed context from the active row, else the stored selection", () => {
    const probe = {
      status: "exists" as const,
      data: {
        workspaceMode: "project" as const,
        workspaceFolderId: "f1",
        id: "c1",
        title: "t",
        status: "regular",
        engine: "direct" as const,
        opencodeAgent: null,
        opencodeModel: null,
        opencodeVariant: null,
        opencodeAutoApprove: false,
        createdAt: "",
        updatedAt: "",
      },
    };
    expect(deriveDisplayedContext(probe, null)).toBe("project:f1");
    // Unknown metadata never claims a context: the stored one is kept.
    expect(deriveDisplayedContext({ status: "unknown", data: null }, "project:f2")).toBe(
      "project:f2",
    );
    // Nothing known at all defaults to Chats.
    expect(deriveDisplayedContext(undefined, null)).toBe(CHATS_CONTEXT);
  });
});
