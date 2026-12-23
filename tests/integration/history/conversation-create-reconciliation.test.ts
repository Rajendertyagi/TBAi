/**
 * POST /api/conversations ordering contract (R2e, owner-approved).
 *
 * The route reconciles an existing creation request by idempotency key BEFORE
 * validating the project folder on a fresh create:
 *
 *   1. durable/`completed` clientRequestId replay,
 *   2. in-flight reconciliation by key,
 *   3. project-folder validation only on the fresh-create path.
 *
 * Keyless creates have no identity to reconcile, so they always take the
 * fresh-create path and are validated too.
 *
 * Each case below is written so it FAILS on the old ordering (validation
 * before any reconciliation):
 *   - a replayed key whose folder was deleted answered 400 instead of its row;
 *   - a keyless project create without a folder answered 400 only by accident
 *     of validation running before creation (kept as the guard against moving
 *     creation ahead of validation).
 *
 * DB isolation: tests/setup.ts (bunfig preload) redirects DATA_DIR to tmp.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { conversationService } from "@/services/storage";
import { folderService } from "@/services/folders.ts";
import conversationsApp from "@/routes/conversations.ts";
import { conversationInput } from "../../helpers/conversation-fixtures";

const app = new Hono();
app.route("/", conversationsApp);

const jsonHeaders = { "Content-Type": "application/json" };

async function post(body: unknown): Promise<{ status: number; body: any }> {
  const res = await app.request("/api/conversations", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* non-JSON */
  }
  return { status: res.status, body: parsed };
}

const created: string[] = [];
const folders: string[] = [];

async function openProject(): Promise<string> {
  const dir = `${process.env.DATA_DIR}/reconcile-project-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const fs = await import("node:fs");
  fs.mkdirSync(dir, { recursive: true });
  const folder = await folderService.openFolder({ path: dir, name: "Reconcile Project" });
  folders.push(folder.id);
  return folder.id;
}

afterEach(async () => {
  for (const id of created.splice(0)) {
    try {
      await conversationService.delete(id);
    } catch {
      /* already gone */
    }
  }
  for (const id of folders.splice(0)) {
    try {
      await folderService.remove(id);
    } catch {
      /* already gone */
    }
  }
});

describe("POST /api/conversations reconciliation ordering", () => {
  it("keyless create into a deleted project folder is rejected with 400", async () => {
    const folderId = await openProject();
    await folderService.remove(folderId);
    folders.length = 0;

    const res = await post({
      title: "keyless dead folder",
      workspaceMode: "project",
      workspaceFolderId: folderId,
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Project folder is not available");
  });

  it("keyed fresh create into a deleted project folder is rejected with 400", async () => {
    const folderId = await openProject();
    await folderService.remove(folderId);
    folders.length = 0;

    const res = await post({
      title: "keyed dead folder",
      workspaceMode: "project",
      workspaceFolderId: folderId,
      clientRequestId: `reconcile-fresh-${Date.now()}`,
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Project folder is not available");
  });

  it("durable replay wins over folder validation: a deleted folder still returns the row", async () => {
    const folderId = await openProject();
    const key = `reconcile-replay-${Date.now()}`;
    const first = await post({
      title: "project draft",
      workspaceMode: "project",
      workspaceFolderId: folderId,
      clientRequestId: key,
    });
    expect(first.status).toBe(200);
    created.push(first.body.id);

    // The project folder disappears after the creation. A retry of the SAME
    // key must replay the row, not fail folder validation.
    await folderService.remove(folderId);
    folders.length = 0;

    const retry = await post({
      title: "project draft",
      workspaceMode: "project",
      workspaceFolderId: folderId,
      clientRequestId: key,
    });
    expect(retry.status).toBe(200);
    expect(retry.body.id).toBe(first.body.id);
    expect(await conversationService.findByClientRequestId(key).then((row) => row?.id)).toBe(
      first.body.id,
    );
  });

  it("conflicting intents on one key return the original row and never mint a second", async () => {
    const folderId = await openProject();
    const key = `reconcile-conflict-${Date.now()}`;
    const first = await post({
      title: "original simple",
      workspaceMode: "simple",
      clientRequestId: key,
    });
    expect(first.status).toBe(200);
    created.push(first.body.id);

    // Same key, different intent (project scope, different engine/title). The
    // key identifies the request; the durable row wins.
    const second = await post({
      title: "conflicting project",
      workspaceMode: "project",
      workspaceFolderId: folderId,
      engine: "opencode",
      clientRequestId: key,
    });
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
    expect(second.body.workspaceMode).toBe("simple");
  });

  it("concurrent keyed creates share one row", async () => {
    const key = `reconcile-concurrent-${Date.now()}`;
    const payload = { title: "concurrent", engine: "direct", clientRequestId: key };
    const [a, b] = await Promise.all([post(payload), post(payload)]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.id).toBe(b.body.id);
    created.push(a.body.id);
  });

  it("a lost response is reconciled by the same-key retry", async () => {
    const key = `reconcile-lost-${Date.now()}`;
    const realCreate = conversationService.create;
    // Commit the row, then lose the response: the client sees a failure while
    // the row exists. The in-memory completed map is never reached.
    conversationService.create = (async (input: Parameters<typeof realCreate>[0]) => {
      await realCreate(input);
      throw new Error("response lost after commit");
    }) as typeof conversationService.create;
    let firstStatus = 0;
    try {
      firstStatus = (await post({ title: "lost response", engine: "direct", clientRequestId: key }))
        .status;
    } finally {
      conversationService.create = realCreate;
    }
    expect(firstStatus).toBeGreaterThanOrEqual(500);

    const retry = await post({ title: "lost response", engine: "direct", clientRequestId: key });
    expect(retry.status).toBe(200);
    created.push(retry.body.id);
    expect(await conversationService.findByClientRequestId(key).then((row) => row?.id)).toBe(
      retry.body.id,
    );
  });

  it("a restart replay resolves the durable row (in-memory maps are gone)", async () => {
    const key = `reconcile-restart-${Date.now()}`;
    // Simulate the row committed by an earlier process: create it directly,
    // bypassing the route's in-memory maps entirely.
    const row = await conversationService.create(
      conversationInput({
        title: "created before restart",
        workspaceMode: "simple",
        clientRequestId: key,
      }),
    );
    created.push(row.id);

    const replay = await post({ title: "after restart", clientRequestId: key });
    expect(replay.status).toBe(200);
    expect(replay.body.id).toBe(row.id);
  });
});
