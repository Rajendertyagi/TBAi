/**
 * Single `scheduler` AI tool (services/scheduler/schedulerTools.ts `runScheduler`).
 *
 * Exercises every `action` (create / list / get / update / delete / run_now)
 * through the one consolidated dispatcher. It reuses the SAME schedulerStore +
 * scheduler coordinator as the REST API, so these tests also guard against the
 * two entry points drifting. Schema-level validation (strict read variants,
 * conditional schedule rules) is checked via `schedulerSchema`. Real LLM
 * execution is avoided — run_now is only exercised on the missing-job branch.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { readFileSync } from "node:fs";
import { repoPath } from "../../helpers/repo-root";
import { db } from "@/db";
import { registry } from "@/config/providers.ts";
import { schedulerStore } from "@/services/scheduler/schedulerStore.ts";
import { clearAllTimers } from "@/services/scheduler/scheduler.ts";
import { runScheduler, type SchedulerResult } from "@/services/scheduler/schedulerTools.ts";
import { schedulerSchema } from "@/lib/validation.ts";
import { getWorkspaceDir } from "@/services/tools.ts";

const PROVIDER_ID = "p1";
const MODEL_ID = "m1";

function seedProvider() {
  db.run(
    `INSERT OR REPLACE INTO provider_configs
       (id, name, type, encrypted_api_key, credential_version, endpoint, model, is_active, created_at, updated_at)
     VALUES (?, ?, 'ollama', NULL, NULL, NULL, ?, 1, ?, ?)`,
    [PROVIDER_ID, "test-ollama", MODEL_ID, Date.now(), Date.now()],
  );
  void registry.loadFromDb(db);
}

function baseCreateArgs(overrides: Record<string, unknown> = {}) {
  return {
    action: "create" as const,
    name: "ai job",
    scheduleType: "once" as const,
    execAt: Date.now() + 3600_000,
    timezone: "UTC",
    providerId: PROVIDER_ID,
    modelId: MODEL_ID,
    workspacePath: getWorkspaceDir(),
    prompt: "do the thing",
    ...overrides,
  };
}

describe("scheduler AI tool (consolidated)", () => {
  beforeEach(() => {
    for (const job of schedulerStore.list()) schedulerStore.remove(job.id);
    seedProvider();
  });
  afterEach(() => {
    for (const job of schedulerStore.list()) schedulerStore.remove(job.id);
    clearAllTimers();
  });

  describe("schema validation", () => {
    it("parses a valid create action", () => {
      const res = schedulerSchema.safeParse(baseCreateArgs());
      expect(res.success).toBe(true);
    });

    it("rejects a cron create without cronExpression (superRefine)", () => {
      const res = schedulerSchema.safeParse(
        baseCreateArgs({ scheduleType: "cron", cronExpression: null }),
      );
      expect(res.success).toBe(false);
    });

    it("rejects list with stray write fields (strict)", () => {
      const res = schedulerSchema.safeParse({ action: "list", name: "x" });
      expect(res.success).toBe(false);
    });

    it("parses a create without providerId/modelId (chat injects them)", () => {
      const { providerId: _p, modelId: _m, ...rest } = baseCreateArgs();
      const res = schedulerSchema.safeParse(rest);
      expect(res.success).toBe(true);
    });

    it("rejects get without jobId (required)", () => {
      const res = schedulerSchema.safeParse({ action: "get" });
      expect(res.success).toBe(false);
    });
  });

  /**
   * Narrow a scheduler tool result to its failure branch.
   *
   * The result is a discriminated union on `ok`, but reading `error` after
   * `expect(res.ok).toBe(false)` does not narrow it - the compiler still reports
   * the `ok: true` member at that line. Asserting through a helper keeps the
   * claim AND the narrowing, and a failure prints the result that came back instead
   * of a property-access error naming a type.
   */
  function assertFailed(
    result: SchedulerResult,
  ): asserts result is Extract<SchedulerResult, { ok: false }> {
    expect(result).toEqual(expect.objectContaining({ ok: false, error: expect.any(String) }));
  }

  describe("create handler narrows args through JobCreate, never `as any`", () => {
    it("has no `as any` in the create handler", () => {
      // A type-level defect compiles silently, so a source guard is the only
      // check that can fail when one is re-introduced. Scoped to the create
      // handler: update() casts its untyped REST args deliberately.
      const source = readFileSync(repoPath("src/services/scheduler/schedulerTools.ts"), "utf8");
      const createStart = source.indexOf("async create(");
      const createEnd = source.indexOf("async list(");
      expect(createStart).toBeGreaterThan(-1);
      expect(createEnd).toBeGreaterThan(createStart);
      expect(source.slice(createStart, createEnd)).not.toMatch(/\bas any\b/);
    });
  });

  describe("runScheduler actions", () => {
    it("create returns ok + job summary and persists it", async () => {
      const res = await runScheduler(baseCreateArgs());
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.action).toBe("create");
      expect(res.job?.id).toBeTruthy();
      expect(res.job?.name).toBe("ai job");
      expect(res.id).toBe(res.job?.id);
      expect(schedulerStore.get(res.job!.id)).not.toBeNull();
    });

    it("create persists the OpenCode engine fields read from typed args", async () => {
      const res = await runScheduler(
        baseCreateArgs({
          engine: "opencode",
          opencodeSessionStrategy: "fresh",
          opencodeAgent: "build",
          opencodeModel: "opencode-model",
          opencodeVariant: "high",
          opencodePermissions: "autonomous_coding",
          workspaceFolderId: "folder-1",
        }),
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      const stored = schedulerStore.get(res.job!.id);
      expect(stored?.engine).toBe("opencode");
      expect(stored?.opencodeSessionStrategy).toBe("fresh");
      expect(stored?.opencodeAgent).toBe("build");
      expect(stored?.opencodeModel).toBe("opencode-model");
      expect(stored?.opencodeVariant).toBe("high");
      expect(stored?.opencodePermissions).toBe("autonomous_coding");
      expect(stored?.workspaceFolderId).toBe("folder-1");
    });

    it("create validates the provider exists", async () => {
      const res = await runScheduler(baseCreateArgs({ providerId: "ghost" }));
      assertFailed(res);
      expect(res.error).toMatch(/does not exist/i);
    });

    it("create without IDs fails with a clear required-message (chat fills them)", async () => {
      const { providerId: _p, modelId: _m, ...rest } = baseCreateArgs();
      const res = await runScheduler(rest as never);
      assertFailed(res);
      expect(res.error).toMatch(/providerId and modelId are required/i);
    });

    it("list returns all jobs", async () => {
      await runScheduler(baseCreateArgs({ name: "a" }));
      await runScheduler(baseCreateArgs({ name: "b" }));
      const res = await runScheduler({ action: "list" });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.jobs?.length).toBe(2);
      expect(res.jobs?.map((j) => j.name).sort()).toEqual(["a", "b"]);
    });

    it("list filters by status", async () => {
      const created = await runScheduler(baseCreateArgs({ name: "active" }));
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      const paused = await runScheduler({
        action: "update",
        jobId: created.job!.id,
        status: "paused",
      });
      expect(paused.ok).toBe(true);
      const activeOnly = await runScheduler({ action: "list", status: "active" });
      expect(activeOnly.ok).toBe(true);
      if (!activeOnly.ok) return;
      expect(activeOnly.jobs?.length).toBe(0);
      const pausedOnly = await runScheduler({ action: "list", status: "paused" });
      expect(pausedOnly.ok).toBe(true);
      if (!pausedOnly.ok) return;
      expect(pausedOnly.jobs?.length).toBe(1);
    });

    it("get returns full detail including the prompt", async () => {
      const created = await runScheduler(baseCreateArgs());
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      const res = await runScheduler({ action: "get", jobId: created.job!.id });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.job?.prompt).toBe("do the thing");
    });

    it("get on a missing job reports failure", async () => {
      const res = await runScheduler({ action: "get", jobId: "nope" });
      assertFailed(res);
      expect(res.error).toMatch(/not found/i);
    });

    it("update changes fields and reschedules", async () => {
      const created = await runScheduler(baseCreateArgs());
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      const res = await runScheduler({
        action: "update",
        jobId: created.job!.id,
        name: "renamed",
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.job?.name).toBe("renamed");
      expect(schedulerStore.get(created.job!.id)?.name).toBe("renamed");
    });

    it("delete soft-deletes (hidden, history retained)", async () => {
      const created = await runScheduler(baseCreateArgs());
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      const res = await runScheduler({
        action: "delete",
        jobId: created.job!.id,
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.id).toBe(created.job!.id);
      // Soft-deleted: not in the active list, but run history remains queryable.
      expect(schedulerStore.list().some((j) => j.id === created.job!.id)).toBe(false);
      expect(schedulerStore.get(created.job!.id)?.status).toBe("deleted");
    });

    it("run_now on a missing job reports failure", async () => {
      const res = await runScheduler({ action: "run_now", jobId: "nope" });
      assertFailed(res);
      expect(res.error).toMatch(/not found/i);
    });
  });
});
