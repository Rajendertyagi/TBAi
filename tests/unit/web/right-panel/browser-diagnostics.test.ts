/**
 * Browser install diagnostics client: the typed body is validated field by
 * field, and every transport failure resolves null (a failed read is never an
 * authoritative "ready").
 */
import { afterEach, describe, expect, it } from "bun:test";
import {
  fetchBrowserDiagnostics,
  parseBrowserDiagnostic,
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
      }),
    ).toMatchObject({
      state: "chrome_missing",
      installHint: "agent-browser install",
      failedChecks: ["chrome.installed"],
    });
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
