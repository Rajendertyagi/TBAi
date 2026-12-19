/**
 * Browser install diagnostics client: the typed body is validated field by
 * field, and every transport failure resolves null (a failed read is never an
 * authoritative "ready").
 */
import { afterEach, describe, expect, it } from "bun:test";
import {
  diagnosticsReadFailed,
  fetchBrowserDiagnostics,
  parseBrowserDiagnostic,
  subscribeDiagnosticsReads,
} from "@web/features/right-panel/browser/browserDiagnostics";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function stubFetch(handler: (url: string) => Response | Promise<Response>): string[] {
  const calls: string[] = [];
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    return Promise.resolve(handler(url));
  }) as typeof fetch;
  return calls;
}

const readyBody = {
  state: "ready",
  message: "agent-browser is ready",
  installHint: null,
  version: "0.45.1",
  checks: [{ id: "chrome.installed", category: "browser", status: "pass", fix: null }],
  failedChecks: [],
  exitCode: 0,
};

describe("parseBrowserDiagnostic", () => {
  it("projects the fields the surface renders", () => {
    expect(parseBrowserDiagnostic(readyBody)).toEqual({
      state: "ready",
      message: "agent-browser is ready",
      installHint: null,
      version: "0.45.1",
      failedChecks: [],
      failedCheckCategories: {},
    });
  });

  it("keeps a missing Chrome actionable", () => {
    expect(
      parseBrowserDiagnostic({
        ...readyBody,
        state: "chrome_missing",
        message: "Chrome missing",
        installHint: "agent-browser install",
        failedChecks: ["chrome.installed"],
        failedCheckCategories: { "chrome.installed": "browser" },
      }),
    ).toMatchObject({
      state: "chrome_missing",
      installHint: "agent-browser install",
      failedChecks: ["chrome.installed"],
      failedCheckCategories: { "chrome.installed": "browser" },
    });
  });

  it("drops everything outside the allowlist, including doctor fix text and exit codes", () => {
    const parsed = parseBrowserDiagnostic({
      ...readyBody,
      state: "doctor_failed",
      failedChecks: ["env.version", 7],
      failedCheckCategories: { "env.version": "cli", other: 42 },
      checks: [{ id: "env.version", fix: "C:\\Users\\dev\\agent-browser.exe --fix" }],
      hostPath: "C:\\Program Files\\agent-browser",
      exitCode: 127,
    });
    expect(parsed).toEqual({
      state: "doctor_failed",
      message: "agent-browser is ready",
      installHint: null,
      version: "0.45.1",
      failedChecks: ["env.version"],
      failedCheckCategories: { "env.version": "cli" },
    });
    expect(JSON.stringify(parsed)).not.toContain("C:\\\\");
    expect(JSON.stringify(parsed)).not.toContain("127");
  });

  it("rejects an unknown state or a non-object body", () => {
    expect(parseBrowserDiagnostic({ ...readyBody, state: "exploded" })).toBeNull();
    expect(parseBrowserDiagnostic(null)).toBeNull();
    expect(parseBrowserDiagnostic("ready")).toBeNull();
  });
});

describe("fetchBrowserDiagnostics", () => {
  it("reads the scope's diagnostics route through the api layer", async () => {
    const calls = stubFetch(() => new Response(JSON.stringify(readyBody), { status: 200 }));

    const diagnostic = await fetchBrowserDiagnostics("project:folder a");

    expect(calls).toEqual(["/api/workbench/browser/diagnostics?scopeKey=project%3Afolder%20a"]);
    expect(diagnostic?.state).toBe("ready");
  });

  it("resolves null on a non-ok answer", async () => {
    stubFetch(() => new Response("{}", { status: 503 }));
    expect(await fetchBrowserDiagnostics("conversation:c1")).toBeNull();
  });

  it("resolves null on a transport failure", async () => {
    stubFetch(() => Promise.reject(new Error("offline")));
    expect(await fetchBrowserDiagnostics("conversation:c1")).toBeNull();
  });

  it("resolves null on an unreadable body", async () => {
    stubFetch(() => new Response("not json", { status: 200 }));
    expect(await fetchBrowserDiagnostics("conversation:c1")).toBeNull();
  });
});

describe("diagnostics read status", () => {
  it("reports a failed read and clears it on the next successful one", async () => {
    const scope = "conversation:read-status";
    const seen: boolean[] = [];
    const unsubscribe = subscribeDiagnosticsReads(() => seen.push(diagnosticsReadFailed(scope)));
    try {
      expect(diagnosticsReadFailed(scope)).toBe(false);

      stubFetch(() => new Response("{}", { status: 503 }));
      await fetchBrowserDiagnostics(scope);
      expect(diagnosticsReadFailed(scope)).toBe(true);

      stubFetch(() => new Response(JSON.stringify(readyBody), { status: 200 }));
      await fetchBrowserDiagnostics(scope);
      expect(diagnosticsReadFailed(scope)).toBe(false);
    } finally {
      unsubscribe();
    }
    // One notification per real change, none for the no-op initial state.
    expect(seen).toEqual([true, false]);
  });
});
