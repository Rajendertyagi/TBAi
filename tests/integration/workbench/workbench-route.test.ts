/**
 * Workbench scope API (`/api/workbench`): the HTTP boundary over the read-only
 * scope resolver.
 *
 * Proven here:
 * - input is Zod-validated (missing / empty / oversized / malformed ids are 400);
 * - failures map to explicit statuses: 404 for a gone identity
 *   (conversation / folder), 409 for an unavailable directory;
 * - a successful answer NEVER contains an absolute path - only the ref and
 *   availability metadata - even though the server resolved the root;
 * - the endpoints never mutate the workspace tree.
 *
 * Isolation: `tests/setup.ts` redirects DATA_DIR and WORKSPACE_DIR to a
 * per-file temp sandbox, so nothing here touches real user data.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { Hono } from "hono";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import workbenchApp from "@/routes/workbench.ts";
import { conversationService } from "@/services/storage";
import { folderService } from "@/services/folders.ts";
import { getWorkspaceDir } from "@/services/tools.ts";
import { canonicalizeRoot } from "@/services/tools.ts";
import { conversationInput } from "../../helpers/conversation-fixtures";

const app = new Hono();
app.route("/api/workbench", workbenchApp);

const WORKSPACE_DIR = getWorkspaceDir();
const createdDirs: string[] = [];

async function appFetch(routePath: string, init: RequestInit = {}) {
  const res = await app.request(routePath, init);
  const text = await res.text();
  return { status: res.status, text, json: () => JSON.parse(text) as Record<string, unknown> };
}

function postJson(routePath: string, body: unknown) {
  return appFetch(routePath, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function newProjectDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tbai-wb-route-"));
  createdDirs.push(dir);
  return dir;
}

async function projectConversation(): Promise<{
  folderId: string;
  conversationId: string;
  root: string;
}> {
  const root = newProjectDir();
  const folder = await folderService.openFolder({ path: root });
  const conversation = await conversationService.create(
    conversationInput({
      title: "Project chat",
      workspaceMode: "project",
      workspaceFolderId: folder.id,
    }),
  );
  return { folderId: folder.id, conversationId: conversation.id, root };
}

async function simpleConversation(): Promise<string> {
  const conversation = await conversationService.create(
    conversationInput({ title: "Simple chat" }),
  );
  return conversation.id;
}

/**
 * The whole point of the API: identities and availability go out, paths never
 * do. Checked against the actual resolved roots so a leak would be caught even
 * if it were embedded in an unexpected field.
 */
function expectNoAbsolutePath(text: string, knownRoots: string[]): void {
  for (const root of knownRoots) expect(text.includes(root)).toBe(false);
  // Bare drive-letter paths ("C:\\...") and POSIX roots ("/home/...").
  expect(text).not.toMatch(/[A-Za-z]:[\\/]/);
  expect(text).not.toMatch(/(^|[":])[\\/]{1,2}[A-Za-z0-9._-]/);
  const parsed = JSON.parse(text) as Record<string, unknown>;
  expect(parsed.path).toBeUndefined();
  expect(parsed.root).toBeUndefined();
}

afterEach(async () => {
  for (const dir of createdDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const { threads } = await conversationService.list();
  for (const row of threads) await conversationService.delete(row.id);
  for (const folder of await folderService.listAll()) await folderService.remove(folder.id);
});

describe("GET /api/workbench/scope", () => {
  it("rejects a missing conversationId with 400", async () => {
    const { status } = await appFetch("/api/workbench/scope");
    expect(status).toBe(400);
  });

  it("rejects empty and oversized conversationIds with 400", async () => {
    expect((await appFetch("/api/workbench/scope?conversationId=")).status).toBe(400);
    expect((await appFetch(`/api/workbench/scope?conversationId=${"x".repeat(201)}`)).status).toBe(
      400,
    );
  });

  it("answers 404 conversation_missing for an unknown conversation", async () => {
    const { status, json } = await appFetch("/api/workbench/scope?conversationId=nope");
    expect(status).toBe(404);
    expect(json().error).toBe("conversation_missing");
  });

  it("resolves a project chat to its project ref with availability, and no path", async () => {
    const { folderId, conversationId, root } = await projectConversation();

    const { status, text, json } = await appFetch(
      `/api/workbench/scope?conversationId=${conversationId}`,
    );

    expect(status).toBe(200);
    const body = json();
    expect(body.ref).toEqual({ kind: "project", folderId });
    expect(body.workspaceKind).toBe("project");
    expect(body.available).toBe(true);
    expectNoAbsolutePath(text, [root, WORKSPACE_DIR]);
  });

  it("resolves a simple chat to a conversation ref, and its scratch root is not exposed", async () => {
    const conversationId = await simpleConversation();

    const { status, text, json } = await appFetch(
      `/api/workbench/scope?conversationId=${conversationId}`,
    );

    expect(status).toBe(200);
    const body = json();
    expect(body.ref).toEqual({ kind: "conversation", conversationId });
    expect(body.workspaceKind).toBe("conversation");
    expect(body.available).toBe(true);
    expectNoAbsolutePath(text, [WORKSPACE_DIR]);
  });

  it("answers 404 folder_missing when the project folder was removed", async () => {
    const { folderId, conversationId } = await projectConversation();
    await folderService.remove(folderId);

    const { status, json } = await appFetch(
      `/api/workbench/scope?conversationId=${conversationId}`,
    );
    expect(status).toBe(404);
    expect(json().error).toBe("folder_missing");
  });

  it("answers 200 available:false when a simple chat's scratch dir is missing, without recreating it", async () => {
    const conversationId = await simpleConversation();
    const scratch = canonicalizeRoot(path.join(WORKSPACE_DIR, "chats", conversationId));
    fs.rmSync(scratch, { recursive: true, force: true });

    const { status, json } = await appFetch(
      `/api/workbench/scope?conversationId=${conversationId}`,
    );
    expect(status).toBe(200);
    expect(json().available).toBe(false);
    expect(fs.existsSync(scratch)).toBe(false);
  });
});

describe("POST /api/workbench/root", () => {
  it("rejects an empty or malformed ref payload with 400", async () => {
    expect((await postJson("/api/workbench/root", {})).status).toBe(400);
    expect(
      (await postJson("/api/workbench/root", { ref: { kind: "global", id: "x" } })).status,
    ).toBe(400);
    expect(
      (await postJson("/api/workbench/root", { ref: { kind: "project", folderId: 42 } })).status,
    ).toBe(400);
    // Strict: an extra key (a client-supplied path) is rejected, not stripped.
    expect(
      (
        await postJson("/api/workbench/root", {
          ref: { kind: "project", folderId: "f1", path: "C:\\secret" },
        })
      ).status,
    ).toBe(400);
  });

  it("resolves a project ref and returns the identity only", async () => {
    const { folderId, root } = await projectConversation();

    const { status, text, json } = await postJson("/api/workbench/root", {
      ref: { kind: "project", folderId },
    });

    expect(status).toBe(200);
    expect(json()).toEqual({
      ref: { kind: "project", folderId },
      workspaceKind: "project",
      available: true,
    });
    expectNoAbsolutePath(text, [root, WORKSPACE_DIR]);
  });

  it("answers 409 folder_unavailable for a simple chat with a missing scratch dir, creating nothing", async () => {
    const conversationId = await simpleConversation();
    const scratch = canonicalizeRoot(path.join(WORKSPACE_DIR, "chats", conversationId));
    fs.rmSync(scratch, { recursive: true, force: true });

    const { status, json } = await postJson("/api/workbench/root", {
      ref: { kind: "conversation", conversationId },
    });

    expect(status).toBe(409);
    expect(json().error).toBe("folder_unavailable");
    expect(fs.existsSync(scratch)).toBe(false);
  });

  it("answers 404 conversation_missing for an unknown conversation ref", async () => {
    const { status, json } = await postJson("/api/workbench/root", {
      ref: { kind: "conversation", conversationId: "nope" },
    });
    expect(status).toBe(404);
    expect(json().error).toBe("conversation_missing");
  });

  it("answers 404 folder_missing for a project ref that addresses a chat folder", async () => {
    const conversationId = await simpleConversation();
    const conversation = await conversationService.get(conversationId);

    const { status, json } = await postJson("/api/workbench/root", {
      ref: { kind: "project", folderId: conversation!.workspaceFolderId },
    });

    expect(status).toBe(404);
    expect(json().error).toBe("folder_missing");
  });

  it("answers 404 conversation_missing for a literal conversation ref to a project chat", async () => {
    const { conversationId } = await projectConversation();

    const { status, json } = await postJson("/api/workbench/root", {
      ref: { kind: "conversation", conversationId },
    });

    expect(status).toBe(404);
    expect(json().error).toBe("conversation_missing");
  });
});
