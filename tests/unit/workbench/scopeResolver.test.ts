/**
 * Workbench scope resolver: pure read-only resolution of a conversation's
 * workspace identity and root.
 *
 * What is proven here, against the real database and filesystem:
 * - a project chat resolves to its registered project folder (sibling chats
 *   share one scope);
 * - a simple chat resolves to itself and to its own scratch root;
 * - unknown conversations and removed folders are structured failures;
 * - a simple chat whose scratch dir vanished is `folder_unavailable` and the
 *   directory is NOT recreated (no mkdir, no migration);
 * - `getWorkspaceDir()` is never called (spy), and no call mutates the
 *   workspace tree (snapshot).
 *
 * Isolation: `tests/setup.ts` redirects DATA_DIR and WORKSPACE_DIR to a
 * per-file temp sandbox, so nothing here touches real user data.
 */
import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { db } from "@/db";
import { conversationService } from "@/services/storage";
import { folderService } from "@/services/folders.ts";
import * as tools from "@/services/tools.ts";
import { canonicalizeRoot } from "@/services/tools.ts";
import { conversationInput } from "../../helpers/conversation-fixtures";
import {
  isWorkspaceRootAvailable,
  resolveWorkspaceRoot,
  resolveWorkspaceScopeRef,
  WorkbenchScopeError,
  workspaceRefKey,
} from "@/services/workbench/scopeResolver";

const WORKSPACE_DIR = tools.getWorkspaceDir();

/** Every temp dir this file created; removed after each test. */
const createdDirs: string[] = [];

afterEach(async () => {
  for (const dir of createdDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const { threads } = await conversationService.list();
  for (const row of threads) await conversationService.delete(row.id);
  for (const folder of await folderService.listAll()) await folderService.remove(folder.id);
  mock.restore();
});

function newProjectDir(prefix = "tbai-wb-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

async function projectConversation(root: string): Promise<string> {
  const folder = await folderService.openFolder({ path: root });
  const conversation = await conversationService.create(
    conversationInput({
      title: "Project chat",
      workspaceMode: "project",
      workspaceFolderId: folder.id,
    }),
  );
  return conversation.id;
}

async function simpleConversation(): Promise<string> {
  const conversation = await conversationService.create(
    conversationInput({ title: "Simple chat" }),
  );
  return conversation.id;
}

/** Recursive `relativePath -> kind:size` map of the workspace tree. */
function snapshotWorkspace(): string[] {
  const entries: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(WORKSPACE_DIR, full);
      if (entry.isDirectory()) {
        entries.push(`dir:${rel}`);
        walk(full);
      } else {
        entries.push(`file:${rel}:${fs.statSync(full).size}`);
      }
    }
  };
  walk(WORKSPACE_DIR);
  return entries.sort();
}

async function expectScopeError(
  promise: Promise<unknown>,
  code: "conversation_missing" | "folder_missing" | "folder_unavailable",
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(WorkbenchScopeError);
    expect((error as WorkbenchScopeError).code).toBe(code);
    return;
  }
  throw new Error(`expected WorkbenchScopeError(${code}) but the call resolved`);
}

describe("resolveWorkspaceScopeRef", () => {
  it("resolves a project chat to its registered project folder", async () => {
    const root = newProjectDir();
    const conversationId = await projectConversation(root);

    const scope = await resolveWorkspaceScopeRef(conversationId);

    expect(scope.workspaceKind).toBe("project");
    expect(scope.ref.kind).toBe("project");
    if (scope.ref.kind !== "project") throw new Error("expected a project ref");
    expect(scope.ref.folderId).toBeString();
    expect(workspaceRefKey(scope.ref)).toBe(`project:${scope.ref.folderId}`);
  });

  it("gives two chats in the same project one identical scope", async () => {
    const root = newProjectDir();
    const folder = await folderService.openFolder({ path: root });
    const create = () =>
      conversationService.create(
        conversationInput({
          title: "Sibling",
          workspaceMode: "project",
          workspaceFolderId: folder.id,
        }),
      );
    const first = await create();
    const second = await create();

    const a = await resolveWorkspaceScopeRef(first.id);
    const b = await resolveWorkspaceScopeRef(second.id);

    expect(a.ref).toEqual(b.ref);
    expect(workspaceRefKey(a.ref)).toBe(workspaceRefKey(b.ref));
  });

  it("resolves a simple chat to itself, never to a project", async () => {
    const conversationId = await simpleConversation();

    const scope = await resolveWorkspaceScopeRef(conversationId);

    expect(scope.workspaceKind).toBe("conversation");
    expect(scope.ref).toEqual({ kind: "conversation", conversationId });
    expect(workspaceRefKey(scope.ref)).toBe(`conversation:${conversationId}`);
  });

  it("fails with conversation_missing for an unknown conversation", async () => {
    await expectScopeError(resolveWorkspaceScopeRef("does-not-exist"), "conversation_missing");
  });

  it("fails with folder_missing when the project folder was removed", async () => {
    const root = newProjectDir();
    const conversationId = await projectConversation(root);
    const scope = await resolveWorkspaceScopeRef(conversationId);
    if (scope.ref.kind !== "project") throw new Error("expected a project ref");
    await folderService.remove(scope.ref.folderId);

    await expectScopeError(resolveWorkspaceScopeRef(conversationId), "folder_missing");
  });
});

describe("resolveWorkspaceRoot", () => {
  it("resolves a project ref to the registered folder root", async () => {
    const root = newProjectDir();
    const conversationId = await projectConversation(root);
    const { ref } = await resolveWorkspaceScopeRef(conversationId);

    const resolved = await resolveWorkspaceRoot(ref);

    expect(resolved).toBe(fs.realpathSync(root));
  });

  it("resolves a conversation ref to the simple chat's scratch root", async () => {
    const conversationId = await simpleConversation();

    const resolved = await resolveWorkspaceRoot({ kind: "conversation", conversationId });

    expect(resolved).toBe(canonicalizeRoot(path.join(WORKSPACE_DIR, "chats", conversationId)));
    expect(fs.statSync(resolved).isDirectory()).toBe(true);
  });

  it("fails with conversation_missing for an unknown conversation ref", async () => {
    await expectScopeError(
      resolveWorkspaceRoot({ kind: "conversation", conversationId: "does-not-exist" }),
      "conversation_missing",
    );
  });

  it("fails with folder_missing for a project ref whose folder row is gone", async () => {
    await expectScopeError(
      resolveWorkspaceRoot({ kind: "project", folderId: "gone" }),
      "folder_missing",
    );
  });

  it("rejects a project ref that addresses a chat-kind folder", async () => {
    const conversationId = await simpleConversation();
    const conversation = await conversationService.get(conversationId);
    const chatFolderId = conversation!.workspaceFolderId!;

    await expectScopeError(
      resolveWorkspaceRoot({ kind: "project", folderId: chatFolderId }),
      "folder_missing",
    );
  });

  it("rejects a literal conversation ref for a project chat", async () => {
    const root = newProjectDir();
    const conversationId = await projectConversation(root);

    // A project chat's scope is its project folder (§2.3.1): the same chat is
    // never addressable through a second, unshared conversation identity.
    await expectScopeError(
      resolveWorkspaceRoot({ kind: "conversation", conversationId }),
      "conversation_missing",
    );
  });

  it("rejects a conversation ref whose bound folder is not a chat folder", async () => {
    const root = newProjectDir();
    const conversationId = await simpleConversation();
    const projectFolder = await folderService.openFolder({ path: root });
    // Smuggled/corrupt binding: a simple-mode row pointing at a project folder.
    db.run("UPDATE conversations SET workspace_folder_id = ? WHERE id = ?", [
      projectFolder.id,
      conversationId,
    ]);

    await expectScopeError(
      resolveWorkspaceRoot({ kind: "conversation", conversationId }),
      "folder_missing",
    );
  });

  it("fails with folder_unavailable for a project whose directory vanished", async () => {
    const root = newProjectDir();
    const conversationId = await projectConversation(root);
    const { ref } = await resolveWorkspaceScopeRef(conversationId);
    fs.rmSync(root, { recursive: true, force: true });

    await expectScopeError(resolveWorkspaceRoot(ref), "folder_unavailable");
    expect(fs.existsSync(root)).toBe(false);
  });

  it("fails with folder_unavailable when a simple chat's scratch dir is missing - and never recreates it", async () => {
    const conversationId = await simpleConversation();
    const ref = { kind: "conversation", conversationId } as const;
    const scratch = path.join(WORKSPACE_DIR, "chats", conversationId);
    expect(fs.existsSync(scratch)).toBe(true);
    fs.rmSync(scratch, { recursive: true, force: true });
    const before = snapshotWorkspace();

    await expectScopeError(resolveWorkspaceRoot(ref), "folder_unavailable");
    expect(await isWorkspaceRootAvailable(ref)).toBe(false);

    expect(fs.existsSync(scratch)).toBe(false);
    expect(snapshotWorkspace()).toEqual(before);
  });
});

describe("hard rules", () => {
  it("never calls getWorkspaceDir, on success or on failure", async () => {
    const spy = spyOn(tools, "getWorkspaceDir");
    try {
      const root = newProjectDir();
      const projectId = await projectConversation(root);
      const simpleId = await simpleConversation();

      const project = await resolveWorkspaceScopeRef(projectId);
      const simple = await resolveWorkspaceScopeRef(simpleId);
      await resolveWorkspaceRoot(project.ref);
      await resolveWorkspaceRoot(simple.ref);
      await expectScopeError(
        resolveWorkspaceRoot({ kind: "conversation", conversationId: "does-not-exist" }),
        "conversation_missing",
      );
      await expectScopeError(
        resolveWorkspaceRoot({ kind: "project", folderId: "gone" }),
        "folder_missing",
      );

      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("never mutates the workspace tree across success and failure paths", async () => {
    const root = newProjectDir();
    const projectId = await projectConversation(root);
    const simpleId = await simpleConversation();
    const projectScope = await resolveWorkspaceScopeRef(projectId);
    const simpleScope = await resolveWorkspaceScopeRef(simpleId);
    const before = snapshotWorkspace();

    await resolveWorkspaceRoot(projectScope.ref);
    await resolveWorkspaceRoot(simpleScope.ref);
    await isWorkspaceRootAvailable(projectScope.ref);
    await isWorkspaceRootAvailable(simpleScope.ref);
    await expectScopeError(resolveWorkspaceScopeRef("does-not-exist"), "conversation_missing");
    await expectScopeError(
      resolveWorkspaceRoot({ kind: "conversation", conversationId: "does-not-exist" }),
      "conversation_missing",
    );

    expect(snapshotWorkspace()).toEqual(before);
  });
});
