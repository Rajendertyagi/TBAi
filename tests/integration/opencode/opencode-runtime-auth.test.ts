/**
 * RUNTIME proof that TBAi can actually authenticate to, and drive, a real
 * OpenCode server.
 *
 * ## The contract this pins (P4 Option B)
 *
 * The managed child runs in official `--service` mode: the server ignores
 * `OPENCODE_PASSWORD` / `OPENCODE_SERVER_PASSWORD`, generates its own
 * password, and writes it into its registration file. TBAi discovers the
 * endpoint and credential from that file — so an ambient password exported
 * by the parent process (another OpenCode server, a terminal it spawned)
 * can never become the server's credential while the client sends a
 * different one. That disagreement was the original 401-everything failure
 * (OpenCode 2.0.22 read `OPENCODE_PASSWORD` first; TBAi's client sent its
 * own generated value); the env-var mechanism behind it is deleted, and
 * these tests now pin the discovery contract against the real binary.
 *
 * Every pre-existing test injected a FAKE binary and asserted against the same
 * production constant, so the whole suite passed while the feature was broken
 * against a real build. These tests close that hole: they spawn the actual
 * binary and use the actual child environment.
 *
 * Skipped unless `TBAI_OPENCODE_RUNTIME_TESTS=1`. See the harness for gating.
 */
import { describe, expect, it, afterAll, beforeAll } from "bun:test";
import { OPENCODE_CONFIG } from "@/config/opencode.ts";
import {
  runtimeAuthHeaders,
  runtimeTestsRequested,
  runtimeUnavailableReason,
  startRuntimeOpenCodeServer,
  type RuntimeOpenCodeServer,
} from "../../harness/opencodeRuntimeHarness.ts";

const reason = runtimeUnavailableReason();
const describeRuntime = runtimeTestsRequested() ? describe : describe.skip;

if (runtimeTestsRequested() && reason) {
  console.warn(`[opencode runtime] enabled but unavailable: ${reason}`);
}

describeRuntime("real OpenCode: the spawned credential is accepted", () => {
  let server: RuntimeOpenCodeServer;

  beforeAll(async () => {
    server = await startRuntimeOpenCodeServer();
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  it("answers its own readiness probe with 200, not 401", async () => {
    // This IS the bug. Before the fix this returned 401 and startup failed.
    const info = await server.json<{ version: string; pid: number }>("/api/info");
    expect(typeof info.version).toBe("string");
    expect(info.pid).toBeGreaterThan(0);
  });

  it("reports a version inside the managed range", async () => {
    const info = await server.json<{ version: string }>("/api/info");
    const [major, minor, patch] = info.version.split(".").map(Number);
    expect(major).toBe(2);
    expect(minor).toBeGreaterThanOrEqual(0);
    expect(patch).toBeGreaterThanOrEqual(0);
  });

  it("rejects an unauthenticated request, so auth is not merely absent", async () => {
    // Proves the server is genuinely protected rather than open. Without this,
    // "we got a 200" would be ambiguous between correct auth and disabled auth.
    const res = await fetch(`${server.baseUrl}/api/info`, {
      signal: AbortSignal.timeout(5000),
    });
    expect(res.status).toBe(401);
  });

  it("rejects a wrong password with the same 401", async () => {
    const res = await fetch(`${server.baseUrl}/api/info`, {
      headers: runtimeAuthHeaders("not-the-password"),
      signal: AbortSignal.timeout(5000),
    });
    expect(res.status).toBe(401);
  });

  it("publishes its provider catalogue for the model-limit check", async () => {
    // The catalogue is what `model.limit.context` is read from, so its presence
    // is the precondition for the limit-propagation runtime evidence.
    const providers = await server.json<unknown>("/api/provider");
    expect(providers).toBeDefined();
  });

  it("supports session creation, the entry point for every Code turn", async () => {
    const created = await server.json<{ id?: string; info?: unknown }>("/api/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    // An id is what a Code session binds to for reload/resume.
    if (created && typeof created === "object" && "id" in created) {
      expect(typeof created.id).toBe("string");
    }
  });
});

// P4 Option B deleted the env-credential mechanism (both names sent to the
// child, legacy override source): the `--service` server ignores those vars
// and generates its own password, discovered from its registration file.
// The former describes pinning that mechanism are deleted with it; the
// ambient-collision proof below pins the replacement contract.

/**
 * The ambient-environment collision, against the real binary.
 *
 * Every other auth test here starts from a parent process that happens to have
 * no `OPENCODE_PASSWORD` of its own, so it cannot see the bug. These two start
 * from a parent that DOES, which is the situation TBAi is in whenever it is
 * launched from inside another OpenCode server or a terminal that one spawned.
 */
describeRuntime("real OpenCode: an inherited ambient credential cannot win", () => {
  it("authenticates TBAi's credential even when the parent exports a different one", async () => {
    const ambient = "ambient-password-from-the-parent-process";
    const saved = process.env.OPENCODE_PASSWORD;
    process.env.OPENCODE_PASSWORD = ambient;
    let server: RuntimeOpenCodeServer;
    try {
      server = await startRuntimeOpenCodeServer();
    } finally {
      if (saved === undefined) delete process.env.OPENCODE_PASSWORD;
      else process.env.OPENCODE_PASSWORD = saved;
    }
    try {
      // The spawned server must accept the discovered registration
      // credential. (Under the deleted env mechanism this was a 401 and
      // startup never completed.)
      const info = await server.json<{ version: string }>("/api/info");
      expect(typeof info.version).toBe("string");

      // And it must NOT accept the ambient value, proving the server
      // generated its own credential rather than inheriting the parent's.
      const res = await fetch(`${server.baseUrl}/api/info`, {
        headers: runtimeAuthHeaders(ambient),
        signal: AbortSignal.timeout(5000),
      });
      expect(res.status).toBe(401);
    } finally {
      await server.stop();
    }
  }, 120_000);

  it("ignores a password env var handed to the child", async () => {
    // P4 Option B: in `--service` mode the server ignores
    // `OPENCODE_PASSWORD` entirely (measured against 2.5.1) and generates
    // its own, so a credential planted in the child env authenticates
    // nothing — only the discovered registration password works.
    const server = await startRuntimeOpenCodeServer(OPENCODE_CONFIG, {
      OPENCODE_PASSWORD: "someone-elses-password",
    });
    try {
      const planted = await fetch(`${server.baseUrl}/api/info`, {
        headers: runtimeAuthHeaders("someone-elses-password"),
        signal: AbortSignal.timeout(5000),
      });
      expect(planted.status).toBe(401);

      const info = await server.json<{ version: string }>("/api/info");
      expect(typeof info.version).toBe("string");
    } finally {
      await server.stop();
    }
  }, 120_000);
});
