import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { promises as fs } from "node:fs";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import path from "node:path";
import { Service } from "@opencode/client/service";
import { OPENCODE_CONFIG } from "@/config/opencode.ts";
import { REPO_ROOT } from "../../helpers/repo-root";
import { stripComments } from "../../helpers/web/source-scope";
import {
  OpenCodeRegistrationRefusalError,
  readOpenCodeRegistration,
  registrationFilenameForChannel,
  removeOpenCodeRegistrationIfOwned,
  resolveRegistrationPath,
  writeOpenCodeRegistration,
  type OpenCodeRegistrationReadOptions,
  type OpenCodeRegistrationRefusalCode,
} from "@/services/opencode/registration.ts";

/**
 * Registration read/write/remove (P3: official `Service.discover` adoption).
 *
 * Adopted discovery goes through the installed client's
 * `Service.discover({file, version})` — the sole authority for endpoint,
 * readiness, version, and pid semantics — with TBAi policy layered on top:
 * metadata-only `lstat` pre-checks (missing / not-regular / size cap), a
 * narrow security gate that extracts only `url` and refuses any
 * non-loopback origin BEFORE `discover()` can probe it (a credential is
 * never sent to a non-loopback origin), a stable-release + floor version
 * predicate, and post-discovery canonical-loopback-origin and
 * non-blank-credential checks. The old full parser and its
 * `openFile`/`now` test seams are deleted, so BT13's actual-bytes, BT14's
 * grow-after-lstat, BT15's handle-lifecycle and BT16's injected-clock
 * cases are gone with it; the size cap is now asserted at the `lstat`
 * pre-check (no probe is sent for an oversized file).
 *
 * Documented divergences from the deleted parser, asserted below rather
 * than hidden: the official result carries no `pid`/`id` (a live pid of 0
 * is accepted by the official probe and cannot be refused from the
 * endpoint), and a file with no `version` is accepted when the live
 * service reports a supported one (the predicate sees only the live
 * version).
 *
 * Every live case runs against a disposable stub service on an ephemeral
 * loopback port; no case reads the real user's state directory.
 */

const ORIGIN = "http://127.0.0.1:4107";
const OTHER_ORIGIN = "http://127.0.0.1:4108";
const PASSWORD = "registration-fixture-password";
const PID = 4242;
const VERSION = "2.2.6";

const MAX_BYTES = OPENCODE_CONFIG.registrationFileMaxBytes;

let root = "";

interface StubService {
  readonly origin: string;
  readonly port: number;
  readonly requests: Array<{ authorization: string | null }>;
  setInfo(info: { version?: string; pid?: number; status?: number }): void;
  stop(): void;
}

const stubs: StubService[] = [];

/** Starts a stub OpenCode service answering GET /api/info on an ephemeral port. */
function startStub(
  options: { hostname?: string; version?: string; pid?: number; status?: number } = {},
): StubService {
  const hostname = options.hostname ?? "127.0.0.1";
  let info = {
    version: options.version ?? VERSION,
    pid: options.pid ?? PID,
    status: options.status ?? 200,
  };
  const requests: StubService["requests"] = [];
  const server = Bun.serve({
    hostname,
    port: 0,
    fetch(req) {
      requests.push({ authorization: req.headers.get("authorization") });
      const url = new URL(req.url);
      if (url.pathname === "/api/info") {
        return Response.json({ version: info.version, pid: info.pid }, { status: info.status });
      }
      return new Response("not found", { status: 404 });
    },
  });
  const hostForUrl = hostname.includes(":") ? `[${hostname}]` : hostname;
  let stopped = false;
  const stub: StubService = {
    origin: `http://${hostForUrl}:${server.port}`,
    port: server.port,
    requests,
    setInfo(next) {
      info = { ...info, ...next };
    },
    stop() {
      if (stopped) return;
      stopped = true;
      server.stop(true);
    },
  };
  stubs.push(stub);
  return stub;
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "tbai-opencode-registration-"));
});

afterEach(() => {
  for (const stub of stubs.splice(0)) stub.stop();
  rmSync(root, { recursive: true, force: true });
});

function recordFor(
  origin: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return { url: origin, pid: PID, password: PASSWORD, version: VERSION, ...overrides };
}

function writeFile(name: string, content: string): string {
  const file = path.join(root, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

function writeRecord(name: string, value: unknown): string {
  return writeFile(name, JSON.stringify(value));
}

/** Runs a read expected to refuse and returns the typed refusal. */
async function refusalOf(promise: Promise<unknown>): Promise<OpenCodeRegistrationRefusalError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof OpenCodeRegistrationRefusalError) return error;
    throw error;
  }
  throw new Error("expected a registration refusal, but the read resolved");
}

function read(file: string, extra: Partial<OpenCodeRegistrationReadOptions> = {}) {
  return readOpenCodeRegistration({ path: file, ...extra });
}

describe("BT1 — fallback path resolution", () => {
  it("uses XDG_STATE_HOME when set", () => {
    const state = path.join(root, "xdg-state");
    const resolved = resolveRegistrationPath({
      env: { XDG_STATE_HOME: state },
      homeDir: path.join(root, "home"),
    });
    expect(resolved).toBe(path.join(state, "opencode", "service.json"));
  });

  it("falls back to <home>/.local/state when the variable is unset", () => {
    const home = path.join(root, "home");
    const resolved = resolveRegistrationPath({ env: {}, homeDir: home });
    expect(resolved).toBe(path.join(home, ".local", "state", "opencode", "service.json"));
  });

  it("reads the resolved path and searches no second location", async () => {
    const stub = startStub();
    const home = path.join(root, "home");
    const fallback = path.join(home, ".local", "state", "opencode", "service.json");
    mkdirSync(path.dirname(fallback), { recursive: true });
    writeFileSync(fallback, JSON.stringify(recordFor(stub.origin)));

    const found = await readOpenCodeRegistration({ env: {}, homeDir: home });
    expect(found.origin).toBe(stub.origin);

    const elsewhere = path.join(root, "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    const error = await refusalOf(
      readOpenCodeRegistration({ env: { XDG_STATE_HOME: elsewhere }, homeDir: home }),
    );
    expect(error.refusal).toBe("registration_missing");
  });
});

describe("BT2/BT3 — channel filename selection", () => {
  it("released channels share service.json", () => {
    for (const channel of ["latest", "beta", "next"]) {
      expect(registrationFilenameForChannel(channel)).toBe("service.json");
    }
    expect(registrationFilenameForChannel()).toBe("service.json");
  });

  it("other channels get a sanitized channel-specific filename", () => {
    expect(registrationFilenameForChannel("dev")).toBe("service-dev.json");
    expect(registrationFilenameForChannel("local")).toBe("service-local.json");
    expect(registrationFilenameForChannel("canary/edge")).toBe("service-canary-edge.json");
    expect(registrationFilenameForChannel("weird channel!")).toBe("service-weird-channel-.json");
  });
});

describe("P3 parity — raw Service.discover vs the TBAi adopted read", () => {
  async function discoverOutcome(file: string): Promise<string> {
    try {
      const endpoint = await Service.discover({ file });
      return endpoint === undefined ? "undefined" : `endpoint:${endpoint.url}`;
    } catch {
      return "throws";
    }
  }

  async function readOutcome(file: string): Promise<string> {
    try {
      const found = await readOpenCodeRegistration({ path: file });
      return `ok:${found.origin}`;
    } catch (error) {
      if (error instanceof OpenCodeRegistrationRefusalError) return error.refusal;
      throw error;
    }
  }

  it("valid record: both succeed with the same origin", async () => {
    const stub = startStub();
    const file = writeRecord("parity-valid.json", recordFor(stub.origin));
    expect(await discoverOutcome(file)).toBe(`endpoint:${stub.origin}`);
    expect(await readOutcome(file)).toBe(`ok:${stub.origin}`);
  });

  it("missing file: discover is undefined, the read refuses registration_missing", async () => {
    const file = path.join(root, "parity-missing.json");
    expect(await discoverOutcome(file)).toBe("undefined");
    expect(await readOutcome(file)).toBe("registration_missing");
  });

  it("malformed JSON: discover is undefined, the gate refuses registration_invalid_shape before any probe", async () => {
    const file = writeFile("parity-malformed.json", "{not json");
    expect(await discoverOutcome(file)).toBe("undefined");
    expect(await readOutcome(file)).toBe("registration_invalid_shape");
  });

  it("wrong shape (array): discover throws, the read refuses registration_invalid_shape", async () => {
    const file = writeFile("parity-array.json", "[]");
    expect(await discoverOutcome(file)).toBe("throws");
    expect(await readOutcome(file)).toBe("registration_invalid_shape");
  });

  it("invalid pid (string): discover is undefined, the read refuses registration_not_discovered", async () => {
    const stub = startStub();
    const file = writeRecord("parity-pid.json", recordFor(stub.origin, { pid: "4242" }));
    expect(await discoverOutcome(file)).toBe("undefined");
    expect(await readOutcome(file)).toBe("registration_not_discovered");
  });

  it("missing password: discover returns an unauthenticated endpoint, the read refuses missing_credential", async () => {
    const stub = startStub();
    const file = writeRecord(
      "parity-nopassword.json",
      recordFor(stub.origin, { password: undefined }),
    );
    // JSON.stringify drops the undefined password, as a real record without one.
    expect(await discoverOutcome(file)).toBe(`endpoint:${stub.origin}`);
    expect(await readOutcome(file)).toBe("missing_credential");
  });

  it("old version: raw discover returns the endpoint, the read refuses registration_unsupported_version", async () => {
    const stub = startStub({ version: "2.0.14" });
    const file = writeRecord("parity-old.json", recordFor(stub.origin, { version: "2.0.14" }));
    expect(await discoverOutcome(file)).toBe(`endpoint:${stub.origin}`);
    expect(await readOutcome(file)).toBe("registration_unsupported_version");
  });
});

describe("BT5 — malformed JSON and wrong shape", () => {
  const cases: ReadonlyArray<readonly [string, string, OpenCodeRegistrationRefusalCode]> = [
    ["invalid JSON", "{not json", "registration_invalid_shape"],
    ["empty file", "", "registration_invalid_shape"],
    ["array", "[]", "registration_invalid_shape"],
    ["scalar", '"record"', "registration_invalid_shape"],
    ["null", "null", "registration_invalid_shape"],
  ];

  for (const [label, content, expected] of cases) {
    it(`refuses ${label}`, async () => {
      const file = writeFile(`case-${label.replaceAll(" ", "-")}.json`, content);
      const error = await refusalOf(read(file));
      expect(error.refusal).toBe(expected);
    });
  }

  it("refuses a record with no url as invalid shape (the official probe cannot address it)", async () => {
    const file = writeRecord("case-missing-url.json", {
      pid: PID,
      password: PASSWORD,
      version: VERSION,
    });
    const error = await refusalOf(read(file));
    expect(error.refusal).toBe("registration_invalid_shape");
  });

  it("refuses a non-numeric pid (live pid mismatch)", async () => {
    const stub = startStub();
    const file = writeRecord("case-pid-string.json", recordFor(stub.origin, { pid: "4242" }));
    const error = await refusalOf(read(file));
    expect(error.refusal).toBe("registration_not_discovered");
  });

  it("refuses a zero pid when the live service reports a different pid", async () => {
    const stub = startStub();
    const file = writeRecord("case-pid-zero.json", recordFor(stub.origin, { pid: 0 }));
    const error = await refusalOf(read(file));
    expect(error.refusal).toBe("registration_not_discovered");
  });

  it("accepts a zero pid when the live service also reports zero (official divergence: the endpoint carries no pid to refuse)", async () => {
    const stub = startStub({ pid: 0 });
    const file = writeRecord("case-pid-zero-live.json", recordFor(stub.origin, { pid: 0 }));
    const found = await read(file);
    expect(found.origin).toBe(stub.origin);
  });

  it("refuses a fractional pid (live pid mismatch)", async () => {
    const stub = startStub();
    const file = writeRecord("case-pid-fraction.json", recordFor(stub.origin, { pid: 42.5 }));
    const error = await refusalOf(read(file));
    expect(error.refusal).toBe("registration_not_discovered");
  });
});

describe("BT6 — missing, empty and whitespace-only password", () => {
  const cases: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
    ["absent", { url: "", pid: PID, version: VERSION }],
    ["empty", { password: "" }],
    ["whitespace-only", { password: "   " }],
  ];

  for (const [label, overrides] of cases) {
    it(`refuses a ${label} password as missing_credential`, async () => {
      const stub = startStub();
      const value =
        label === "absent"
          ? { url: stub.origin, pid: PID, version: VERSION }
          : recordFor(stub.origin, overrides);
      const file = writeRecord(`password-${label}.json`, value);
      const error = await refusalOf(read(file));
      expect(error.refusal).toBe("missing_credential");
      expect(error.message).not.toContain(PASSWORD);
    });
  }
});

describe("BT8 — the version gate (stable-only plus floor, via the discover predicate)", () => {
  it("refuses a prerelease live build", async () => {
    const stub = startStub({ version: "2.2.6-beta.1" });
    const file = writeRecord(
      "version-prerelease.json",
      recordFor(stub.origin, { version: "2.2.6-beta.1" }),
    );
    const error = await refusalOf(read(file));
    expect(error.refusal).toBe("registration_unsupported_version");
  });

  it("refuses a non-version live build", async () => {
    const stub = startStub({ version: "latest" });
    const file = writeRecord("version-latest.json", recordFor(stub.origin, { version: "latest" }));
    const error = await refusalOf(read(file));
    expect(error.refusal).toBe("registration_unsupported_version");
  });

  it("refuses a stable build below the floor", async () => {
    const stub = startStub({ version: "2.0.14" });
    const file = writeRecord(
      "version-below-floor.json",
      recordFor(stub.origin, { version: "2.0.14" }),
    );
    const error = await refusalOf(read(file));
    expect(error.refusal).toBe("registration_unsupported_version");
  });

  it("accepts the audited stable version at the floor", async () => {
    const stub = startStub();
    const file = writeRecord("version-audited.json", recordFor(stub.origin));
    const found = await read(file);
    expect(found.version).toBe(VERSION);
  });

  it("accepts a newer stable build", async () => {
    const stub = startStub({ version: "2.5.1" });
    const file = writeRecord("version-newer.json", recordFor(stub.origin, { version: "2.5.1" }));
    const found = await read(file);
    expect(found.version).toBe("2.5.1");
  });

  it("accepts a record with no version when the live service reports a supported one (official divergence: the predicate sees only the live version)", async () => {
    const stub = startStub();
    const file = writeRecord("version-absent.json", {
      url: stub.origin,
      pid: PID,
      password: PASSWORD,
    });
    const found = await read(file);
    expect(found.version).toBe(VERSION);
  });
});

describe("BT9 — URL validation", () => {
  const cases: ReadonlyArray<
    readonly [string, (origin: string, port: number) => string, OpenCodeRegistrationRefusalCode]
  > = [
    ["path", (origin) => `${origin}/api`, "registration_invalid_url"],
    ["query", (origin) => `${origin}/?x=1`, "registration_invalid_url"],
    ["fragment", (origin) => `${origin}/#x`, "registration_invalid_url"],
    [
      "userinfo",
      (_origin, port) => `http://user:secret@127.0.0.1:${port}`,
      "registration_invalid_url",
    ],
    ["relative url", (_origin, port) => `127.0.0.1:${port}`, "registration_invalid_url"],
    ["non-HTTP scheme", (_origin, port) => `ftp://127.0.0.1:${port}`, "registration_invalid_url"],
  ];

  for (const [label, urlOf, expected] of cases) {
    it(`refuses ${label}`, async () => {
      const stub = startStub();
      const file = writeRecord(
        `url-${label.replaceAll(" ", "-")}.json`,
        recordFor(stub.origin, { url: urlOf(stub.origin, stub.port) }),
      );
      const error = await refusalOf(read(file));
      expect(error.refusal).toBe(expected);
    });
  }

  it("refuses a remote hostname at the gate, before any probe", async () => {
    const stub = startStub();
    const file = writeRecord(
      "url-remote-name.json",
      recordFor(stub.origin, { url: `http://opencode.internal:${stub.port}` }),
    );
    const error = await refusalOf(read(file));
    expect(error.refusal).toBe("registration_non_loopback");
    expect(stub.requests).toHaveLength(0);
  });

  it("accepts loopback IPv4 and localhost over HTTP, canonicalized", async () => {
    const stub = startStub({ hostname: "0.0.0.0" });
    for (const [url, origin] of [
      [`HTTP://127.0.0.1:${stub.port}/`, `http://127.0.0.1:${stub.port}`],
      [`http://localhost:${stub.port}`, `http://localhost:${stub.port}`],
    ] as const) {
      const file = writeRecord(
        `url-ok-${origin.replaceAll(/[^a-z0-9]/gi, "")}.json`,
        recordFor(stub.origin, { url }),
      );
      const found = await read(file);
      expect(found.origin).toBe(origin);
    }
  });
});

/** LAN IPv4 address for the non-loopback case, when this host has one. */
const lanAddress =
  Object.values(networkInterfaces())
    .flat()
    .find((entry) => entry !== undefined && !entry.internal && entry.family === "IPv4")?.address ??
  null;

describe("BT9 (continued) — non-loopback endpoint", () => {
  it.skipIf(lanAddress === null)(
    "refuses a non-loopback registration file with zero requests to the service",
    async () => {
      const stub = startStub({ hostname: "0.0.0.0" });
      const lanOrigin = `http://${lanAddress}:${stub.port}`;
      const file = writeRecord("url-non-loopback.json", recordFor(lanOrigin));
      const error = await refusalOf(read(file));
      expect(error.refusal).toBe("registration_non_loopback");
      // The security gate refuses before Service.discover() can probe:
      // no credential is ever sent to a non-loopback origin.
      expect(stub.requests).toHaveLength(0);
    },
  );
});

/**
 * File-symlink capability probe. This host measured EPERM, so the file-symlink
 * case is BLOCKED rather than exercised.
 */
const symlinkAvailable = (() => {
  const probe = mkdtempSync(path.join(tmpdir(), "tbai-symlink-probe-"));
  try {
    const target = path.join(probe, "target");
    writeFileSync(target, "x");
    symlinkSync(target, path.join(probe, "link"));
    return true;
  } catch {
    return false;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

/**
 * Directory reparse-point capability probe (junction on Windows, directory
 * symlink elsewhere). Skips gracefully in environments without required privileges.
 */
const directoryReparseAvailable = (() => {
  const probe = mkdtempSync(path.join(tmpdir(), "tbai-junction-probe-"));
  try {
    const target = path.join(probe, "target-directory");
    mkdirSync(target, { recursive: true });
    symlinkSync(
      target,
      path.join(probe, "link"),
      process.platform === "win32" ? "junction" : "dir",
    );
    return true;
  } catch {
    return false;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

describe("BT10 — non-regular files", () => {
  it.skipIf(!symlinkAvailable)(
    "refuses a file symlink at lstat [BLOCKED here: needs SeCreateSymbolicLinkPrivilege or Developer Mode]",
    async () => {
      const stub = startStub();
      const target = writeRecord("real-record.json", recordFor(stub.origin));
      const link = path.join(root, "service-link.json");
      symlinkSync(target, link);
      const error = await refusalOf(read(link));
      expect(error.refusal).toBe("registration_not_regular");
    },
  );

  it.skipIf(!directoryReparseAvailable)("refuses a directory reparse point at lstat", async () => {
    const stub = startStub();
    const target = path.join(root, "target-directory");
    mkdirSync(target, { recursive: true });
    writeFileSync(path.join(target, "service.json"), JSON.stringify(recordFor(stub.origin)));
    const link = path.join(root, "service-junction.json");
    // A directory junction on Windows, a directory symlink elsewhere: both are
    // reparse points. The lstat assertion proves a real reparse point was created
    // before the reader is asked to refuse it.
    symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    const error = await refusalOf(read(link));
    expect(error.refusal).toBe("registration_not_regular");
  });

  it("refuses a directory at lstat", async () => {
    const directory = path.join(root, "service.json");
    mkdirSync(directory, { recursive: true });
    const error = await refusalOf(read(directory));
    expect(error.refusal).toBe("registration_not_regular");
  });

  it("refuses a non-regular opened object at the gate fstat (remove path has no lstat pre-check)", async () => {
    const directory = path.join(root, "gate-directory.json");
    mkdirSync(directory, { recursive: true });
    // removeOpenCodeRegistrationIfOwned goes straight to the gate: only the
    // opened-handle fstat can refuse this directory before any read.
    const removed = await removeOpenCodeRegistrationIfOwned({
      path: directory,
      pid: PID,
      origin: ORIGIN,
    });
    expect(removed).toBe(false);
    expect(lstatSync(directory).isDirectory()).toBe(true);
  });
});

describe("BT11 — official discovery only, managed publication unchanged", () => {
  it("uses Service.discover behind the narrow gate, never ensure/stop, and no full validator", () => {
    const source = stripComments(
      readFileSync(path.join(REPO_ROOT, "src/services/opencode/registration.ts"), "utf8"),
    );
    expect(source).toContain("Service.discover");
    expect(source).toContain("readRegistrationGate");
    expect(source).toContain("handle.stat()");
    expect(source).toContain("registration_read_timeout");
    expect(source).not.toContain("Service.ensure");
    expect(source).not.toContain("Service.stop");
    expect(source).not.toContain("validateRegistration");
    // Managed publication is atomic (temp file + rename) and cleanup is ownership-guarded.
    expect(source).toContain("writeOpenCodeRegistration");
    expect(source).toContain("removeOpenCodeRegistrationIfOwned");
    expect(source).toContain("fs.rename(tmp, file)");
  });
});

describe("BT12 — stable versus beta", () => {
  it("cannot distinguish them when both share the filename and version", async () => {
    expect(registrationFilenameForChannel("latest")).toBe(registrationFilenameForChannel("beta"));

    const stub = startStub();
    const file = writeRecord("shared.json", recordFor(stub.origin));
    const latest = await read(file, { channel: "latest" });
    const beta = await read(file, { channel: "beta" });

    expect(latest.origin).toBe(beta.origin);
    expect(latest.version).toBe(beta.version);
    // The record carries no channel field; the documented limitation is that
    // the gate cannot tell a stable build from a beta build that reports the
    // same version. No fabricated detection is added (§2.2, D2).
    expect(Object.keys(latest)).not.toContain("channel");
  });
});

describe("BT13 — the size cap is enforced before discovery", () => {
  it("refuses an oversized file and sends no probe", async () => {
    const stub = startStub();
    const content = `${JSON.stringify(recordFor(stub.origin))}${" ".repeat(MAX_BYTES)}`;
    const file = writeFile("oversized.json", content);
    const error = await refusalOf(read(file));
    expect(error.refusal).toBe("registration_too_large");
    expect(stub.requests).toHaveLength(0);
  });
});

describe("cancellation", () => {
  it("refuses a read cancelled before discovery", async () => {
    const stub = startStub();
    const file = writeRecord("cancelled.json", recordFor(stub.origin));
    const controller = new AbortController();
    controller.abort();
    const error = await refusalOf(read(file, { signal: controller.signal }));
    expect(error.refusal).toBe("registration_read_failed");
    expect(stub.requests).toHaveLength(0);
  });
});

describe("gate deadline and handle lifecycle", () => {
  it("refuses with registration_read_timeout when the gate budget is exhausted, sends no probe, and leaves the file reusable", async () => {
    const stub = startStub();
    const file = writeRecord("deadline.json", recordFor(stub.origin));
    const config = { ...OPENCODE_CONFIG, registrationReadTimeoutMs: 0 };
    const error = await refusalOf(read(file, { config }));
    expect(error.refusal).toBe("registration_read_timeout");
    expect(stub.requests).toHaveLength(0);
    // The gate handle was closed on the timeout path: the same file reads
    // cleanly under the default budget immediately afterwards.
    const found = await read(file);
    expect(found.origin).toBe(stub.origin);
  });

  it("closes the gate handle on a parse failure: the file can be overwritten and read afterwards", async () => {
    const stub = startStub();
    const file = writeFile("parse-failure.json", "{not json");
    const error = await refusalOf(read(file));
    expect(error.refusal).toBe("registration_invalid_shape");
    writeFileSync(file, JSON.stringify(recordFor(stub.origin)));
    const found = await read(file);
    expect(found.origin).toBe(stub.origin);
  });
});

describe("writeOpenCodeRegistration", () => {
  it("writes valid JSON atomically with 0600 mode", async () => {
    const file = path.join(root, "state", "opencode", "service.json");
    const written = await writeOpenCodeRegistration(
      { origin: ORIGIN, pid: PID, password: PASSWORD, version: VERSION, id: "svc-1" },
      { path: file },
    );

    expect(written).toEqual({
      path: file,
      origin: ORIGIN,
      pid: PID,
      password: PASSWORD,
      version: VERSION,
      id: "svc-1",
    });
    const raw = readFileSync(file, "utf8");
    expect(JSON.parse(raw)).toEqual({
      url: ORIGIN,
      pid: PID,
      password: PASSWORD,
      version: VERSION,
      id: "svc-1",
    });
    if (process.platform !== "win32") {
      const mode = lstatSync(file).mode & 0o777;
      expect(mode).toBe(0o600);
    }
    // No temp files left behind in the target directory.
    const entries = await fs.readdir(path.dirname(file));
    expect(entries).toEqual(["service.json"]);
  });

  it("enforces valid positive PID, loopback origin, non-empty password, and stable version", async () => {
    const file = path.join(root, "bad.json");
    const cases: Array<[Record<string, unknown>, OpenCodeRegistrationRefusalCode]> = [
      [
        { origin: ORIGIN, pid: 0, password: PASSWORD, version: VERSION },
        "registration_invalid_pid",
      ],
      [
        { origin: ORIGIN, pid: -1, password: PASSWORD, version: VERSION },
        "registration_invalid_pid",
      ],
      [
        { origin: ORIGIN, pid: 1.5, password: PASSWORD, version: VERSION },
        "registration_invalid_pid",
      ],
      [
        { origin: "http://10.0.0.5:4096", pid: PID, password: PASSWORD, version: VERSION },
        "registration_non_loopback",
      ],
      [{ origin: ORIGIN, pid: PID, password: "", version: VERSION }, "missing_credential"],
      [{ origin: ORIGIN, pid: PID, password: "   ", version: VERSION }, "missing_credential"],
      [
        { origin: ORIGIN, pid: PID, password: PASSWORD, version: "latest" },
        "registration_unsupported_version",
      ],
      [
        { origin: ORIGIN, pid: PID, password: PASSWORD, version: "2.2.6-beta.1" },
        "registration_unsupported_version",
      ],
    ];

    for (const [input, expected] of cases) {
      const error = await refusalOf(writeOpenCodeRegistration(input as never, { path: file }));
      expect(error).toBeInstanceOf(OpenCodeRegistrationRefusalError);
      expect(error.refusal).toBe(expected);
    }
  });
});

describe("removeOpenCodeRegistrationIfOwned", () => {
  /** A pid that is certainly dead: a child spawned here and already exited. */
  async function deadPid(): Promise<number> {
    const child = Bun.spawn({ cmd: ["bun", "-e", ""], stdout: "ignore", stderr: "ignore" });
    const pid = child.pid;
    await child.exited;
    return pid;
  }

  it("owned alive: removes when the file pid equals the owned live pid and the origin matches", async () => {
    const file = path.join(root, "owned-alive.json");
    await writeOpenCodeRegistration(
      { origin: ORIGIN, pid: process.pid, password: PASSWORD, version: VERSION, id: "svc-1" },
      { path: file },
    );

    const removed = await removeOpenCodeRegistrationIfOwned({
      path: file,
      pid: process.pid,
      origin: ORIGIN,
      id: "svc-1",
    });
    expect(removed).toBe(true);
    await expect(fs.stat(file)).rejects.toThrow();
  });

  it("owned dead: removes when the file pid equals the owned pid and that child has already exited", async () => {
    const pid = await deadPid();
    const file = path.join(root, "owned-dead.json");
    await writeOpenCodeRegistration(
      { origin: ORIGIN, pid, password: PASSWORD, version: VERSION },
      { path: file },
    );

    const removed = await removeOpenCodeRegistrationIfOwned({
      path: file,
      pid,
      origin: ORIGIN,
    });
    expect(removed).toBe(true);
    await expect(fs.stat(file)).rejects.toThrow();
  });

  it("foreign alive: leaves the file when it names a live pid TBAi does not own, even at the same origin", async () => {
    const owned = await deadPid();
    const file = path.join(root, "foreign-alive.json");
    await writeOpenCodeRegistration(
      { origin: ORIGIN, pid: process.pid, password: PASSWORD, version: VERSION },
      { path: file },
    );

    const removed = await removeOpenCodeRegistrationIfOwned({
      path: file,
      pid: owned,
      origin: ORIGIN,
    });
    expect(removed).toBe(false);
    expect(lstatSync(file).isFile()).toBe(true);
  });

  it("foreign dead: leaves the file when it names a dead pid TBAi does not own", async () => {
    const owned = await deadPid();
    let foreign = await deadPid();
    while (foreign === owned) foreign = await deadPid();
    const file = path.join(root, "foreign-dead.json");
    await writeOpenCodeRegistration(
      { origin: ORIGIN, pid: foreign, password: PASSWORD, version: VERSION },
      { path: file },
    );

    const removed = await removeOpenCodeRegistrationIfOwned({
      path: file,
      pid: owned,
      origin: ORIGIN,
    });
    expect(removed).toBe(false);
    expect(lstatSync(file).isFile()).toBe(true);
  });

  it("leaves the file untouched when the origin does not match", async () => {
    const file = path.join(root, "foreign-origin.json");
    await writeOpenCodeRegistration(
      { origin: ORIGIN, pid: PID, password: PASSWORD, version: VERSION, id: "svc-1" },
      { path: file },
    );

    const removed = await removeOpenCodeRegistrationIfOwned({
      path: file,
      pid: PID,
      origin: OTHER_ORIGIN,
    });
    expect(removed).toBe(false);
    expect(lstatSync(file).isFile()).toBe(true);
  });

  it("returns false gracefully when the file does not exist", async () => {
    const removed = await removeOpenCodeRegistrationIfOwned({
      path: path.join(root, "missing.json"),
      pid: PID,
      origin: ORIGIN,
    });
    expect(removed).toBe(false);
  });
});
