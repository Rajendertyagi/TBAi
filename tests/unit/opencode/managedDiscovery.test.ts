/**
 * Safety branches of `waitForManagedDiscovery` (P4 Option B, audit Minor 1).
 *
 * The managed endpoint is trusted only when the profile registration file
 * names the exact child TBAi spawned AND the discovered endpoint matches
 * that identity's origin with a usable credential. These cases pin the
 * refusals: a foreign/stale pid is never even probed, a missing or blank
 * credential and an origin mismatch keep retrying until the bounded
 * timeout (no target is ever handed out), shutdown cancels promptly, and
 * a child exit during the wait is reported as the exit — never as a
 * timeout. `Service.discover` is stubbed with a call counter so "never
 * probed" is asserted, not assumed.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OPENCODE_CONFIG, type OpenCodeConfig } from "@/config/opencode.ts";

type StubEndpoint = {
  readonly url: string;
  readonly auth?: { readonly type: "basic"; readonly username: string; readonly password: string };
};

let discoverCalls = 0;
let discoverImpl: () => Promise<StubEndpoint | undefined> = async () => undefined;

// Registered BEFORE importing serverManager so its `Service` binding is the
// stub. `ensure`/`stop` throw: the managed path must never call them (D6).
mock.module("@opencode/client/service", () => ({
  Service: {
    discover: async () => {
      discoverCalls += 1;
      return discoverImpl();
    },
    headers: (endpoint: StubEndpoint) =>
      endpoint.auth === undefined
        ? undefined
        : {
            authorization:
              "Basic " +
              Buffer.from(`${endpoint.auth.username}:${endpoint.auth.password}`).toString("base64"),
          },
    ensure: async () => {
      throw new Error("Service.ensure must not be called by the managed path");
    },
    stop: async () => {
      throw new Error("Service.stop must not be called by the managed path");
    },
  },
}));

const {
  waitForManagedDiscovery,
  OpenCodeDiscoveryTimeoutError,
  OpenCodeProcessExitedError,
  OpenCodeReadinessCancelledError,
} = await import("@/services/opencode/serverManager.ts");

const EXPECTED_PID = 424242;
const ORIGIN = "http://127.0.0.1:49152";
const OTHER_ORIGIN = "http://127.0.0.1:49153";
const NEVER_EXITED = new Promise<number>(() => undefined);

const FAST_CONFIG: OpenCodeConfig = {
  ...OPENCODE_CONFIG,
  startupTimeoutMs: 150,
  readyPollMs: 5,
};

let dir = "";
let file = "";

function writeRegistration(record: Record<string, unknown>): void {
  fs.writeFileSync(file, JSON.stringify(record));
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tbai-managed-discovery-"));
  file = path.join(dir, "service.json");
  discoverCalls = 0;
  discoverImpl = async () => undefined;
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("waitForManagedDiscovery safety branches", () => {
  it("returns the endpoint when registration and discovery agree", async () => {
    writeRegistration({ url: ORIGIN, pid: EXPECTED_PID, password: "file-pw", version: "2.5.1" });
    discoverImpl = async () => ({
      url: ORIGIN,
      auth: { type: "basic", username: "opencode", password: "discovered-pw" },
    });

    const discovered = await waitForManagedDiscovery({
      file,
      config: FAST_CONFIG,
      expectedPid: EXPECTED_PID,
      getStopping: () => false,
      exited: NEVER_EXITED,
    });

    expect(discovered).toEqual({
      baseUrl: ORIGIN,
      port: 49152,
      password: "discovered-pw",
      pid: EXPECTED_PID,
    });
    expect(discoverCalls).toBeGreaterThan(0);
  });

  it("never probes discovery when the registration names a different pid", async () => {
    writeRegistration({
      url: ORIGIN,
      pid: EXPECTED_PID + 1,
      password: "file-pw",
      version: "2.5.1",
    });
    // Would succeed if probed — the assertion is that it never is.
    discoverImpl = async () => ({
      url: ORIGIN,
      auth: { type: "basic", username: "opencode", password: "discovered-pw" },
    });

    await expect(
      waitForManagedDiscovery({
        file,
        config: FAST_CONFIG,
        expectedPid: EXPECTED_PID,
        getStopping: () => false,
        exited: NEVER_EXITED,
      }),
    ).rejects.toBeInstanceOf(OpenCodeDiscoveryTimeoutError);
    expect(discoverCalls).toBe(0);
  });

  it("keeps retrying until timeout when the registration carries no password", async () => {
    writeRegistration({ url: ORIGIN, pid: EXPECTED_PID, version: "2.5.1" });
    discoverImpl = async () => ({ url: ORIGIN, auth: undefined });

    await expect(
      waitForManagedDiscovery({
        file,
        config: FAST_CONFIG,
        expectedPid: EXPECTED_PID,
        getStopping: () => false,
        exited: NEVER_EXITED,
      }),
    ).rejects.toBeInstanceOf(OpenCodeDiscoveryTimeoutError);
    expect(discoverCalls).toBeGreaterThan(1);
  });

  it("keeps retrying until timeout when the discovered password is blank", async () => {
    writeRegistration({ url: ORIGIN, pid: EXPECTED_PID, password: "file-pw", version: "2.5.1" });
    discoverImpl = async () => ({
      url: ORIGIN,
      auth: { type: "basic", username: "opencode", password: "   " },
    });

    await expect(
      waitForManagedDiscovery({
        file,
        config: FAST_CONFIG,
        expectedPid: EXPECTED_PID,
        getStopping: () => false,
        exited: NEVER_EXITED,
      }),
    ).rejects.toBeInstanceOf(OpenCodeDiscoveryTimeoutError);
    expect(discoverCalls).toBeGreaterThan(1);
  });

  it("keeps retrying until timeout when the discovered origin differs from the registration origin", async () => {
    writeRegistration({ url: ORIGIN, pid: EXPECTED_PID, password: "file-pw", version: "2.5.1" });
    discoverImpl = async () => ({
      url: OTHER_ORIGIN,
      auth: { type: "basic", username: "opencode", password: "discovered-pw" },
    });

    await expect(
      waitForManagedDiscovery({
        file,
        config: FAST_CONFIG,
        expectedPid: EXPECTED_PID,
        getStopping: () => false,
        exited: NEVER_EXITED,
      }),
    ).rejects.toBeInstanceOf(OpenCodeDiscoveryTimeoutError);
    expect(discoverCalls).toBeGreaterThan(1);
  });

  it("cancels promptly when shutdown begins during the wait", async () => {
    let stopping = false;
    setTimeout(() => {
      stopping = true;
    }, 40);
    const startedMs = Date.now();

    await expect(
      waitForManagedDiscovery({
        file,
        config: { ...FAST_CONFIG, startupTimeoutMs: 5_000 },
        expectedPid: EXPECTED_PID,
        getStopping: () => stopping,
        exited: NEVER_EXITED,
      }),
    ).rejects.toBeInstanceOf(OpenCodeReadinessCancelledError);
    expect(Date.now() - startedMs).toBeLessThan(2_000);
  });

  it("reports child exit while polling for the registration", async () => {
    const exited = new Promise<number>((resolve) => {
      setTimeout(() => resolve(3), 40);
    });
    const startedMs = Date.now();

    await expect(
      waitForManagedDiscovery({
        file,
        config: { ...FAST_CONFIG, startupTimeoutMs: 5_000 },
        expectedPid: EXPECTED_PID,
        getStopping: () => false,
        exited,
      }),
    ).rejects.toBeInstanceOf(OpenCodeProcessExitedError);
    expect(Date.now() - startedMs).toBeLessThan(2_000);
  });

  it("reports child exit while a discovery probe is in flight", async () => {
    writeRegistration({ url: ORIGIN, pid: EXPECTED_PID, password: "file-pw", version: "2.5.1" });
    discoverImpl = () => new Promise<StubEndpoint | undefined>(() => undefined);
    const exited = new Promise<number>((resolve) => {
      setTimeout(() => resolve(3), 40);
    });
    const startedMs = Date.now();

    await expect(
      waitForManagedDiscovery({
        file,
        config: { ...FAST_CONFIG, startupTimeoutMs: 5_000 },
        expectedPid: EXPECTED_PID,
        getStopping: () => false,
        exited,
      }),
    ).rejects.toBeInstanceOf(OpenCodeProcessExitedError);
    expect(Date.now() - startedMs).toBeLessThan(2_000);
    expect(discoverCalls).toBeGreaterThan(0);
  });
});
