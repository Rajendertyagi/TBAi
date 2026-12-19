/**
 * The packaged origin allowlist, asserted as a contract.
 *
 * G1 (`bun run verify:packaged-origin`) drives the packaged Tauri WebView
 * through `tauri-driver` + `msedgedriver` and reads the origin the app really
 * runs with. It is GATED on a machine without those drivers (P3c, decision 8),
 * but the fact it verifies is checkable in process: the WebView's origin must
 * be one the CORS policy trusts, or the packaged page cannot read its own API.
 *
 * These tests pin that contract:
 *
 *  - the expected origin comes from the G1 verifier itself
 *    (`EXPECTED_PACKAGED_ORIGIN`), so the allowlist and the tool cannot drift;
 *  - every entry is a bare localhost origin - no wildcard, no path, no remote
 *    host;
 *  - `isAllowedCorsOrigin` accepts every entry even when no page port is
 *    served, and refuses foreign origins;
 *  - with no served ports, the policy's answer is EXACTLY membership in this
 *    list - nothing else slips through.
 */
import { describe, expect, it } from "bun:test";
import {
  PACKAGED_APP_ORIGINS,
  isAllowedCorsOrigin,
  loopbackOriginsForPort,
} from "@/config/cors.ts";
import { EXPECTED_PACKAGED_ORIGIN } from "../../../scripts/verify-packaged-webview-origin";

/** The allowlist as plain strings: the tuple's literal union is not the contract. */
const PACKAGED: readonly string[] = PACKAGED_APP_ORIGINS;

describe("packaged origin allowlist", () => {
  it("contains the origin G1 expects the packaged WebView to run with", () => {
    expect(PACKAGED).toContain(EXPECTED_PACKAGED_ORIGIN);
  });

  it("is a closed set of bare localhost origins, with no wildcard", () => {
    expect(PACKAGED.length).toBeGreaterThan(0);
    expect(new Set(PACKAGED).size).toBe(PACKAGED.length);
    for (const origin of PACKAGED) {
      expect(origin).not.toContain("*");
      const url = new URL(origin);
      // A bare origin: root path only, no query, no fragment.
      expect(url.search).toBe("");
      expect(url.hash).toBe("");
      expect(url.pathname === "" || url.pathname === "/").toBe(true);
      // The packaged app is a local page. A public host here would hand a
      // remote page read access to the API.
      const host = url.hostname;
      expect(host === "localhost" || host.endsWith(".localhost")).toBe(true);
    }
  });

  it("is exactly what the policy trusts when no page port is served", () => {
    const candidates = [
      ...PACKAGED,
      EXPECTED_PACKAGED_ORIGIN,
      "http://localhost:3000",
      "http://127.0.0.1:3000",
      "https://evil.example",
      "http://malicious.com",
      "http://evil.localhost:8080",
      "http://app.localhost.evil.example",
      "http://app.localhost:80",
      "http://app.localhost/evil",
      "app://localhost.evil",
      "null",
      "",
      "not-a-url",
    ];
    for (const origin of candidates) {
      expect(isAllowedCorsOrigin(origin, [])).toBe(PACKAGED.includes(origin));
    }
  });

  it("does not widen into 'any localhost': a loopback origin needs its port served", () => {
    // The served-port set is the only other thing the policy trusts, and it is
    // supplied by the listener - never by the packaged allowlist.
    for (const origin of loopbackOriginsForPort(4321)) {
      expect(isAllowedCorsOrigin(origin, [])).toBe(false);
      expect(isAllowedCorsOrigin(origin, [4321])).toBe(true);
    }
  });

  it.each([
    ["a public origin", "https://evil.example"],
    ["a lookalike host", "http://app.localhost.evil.example"],
    ["the packaged host with a port", "http://app.localhost:80"],
    ["the packaged host with a path", "http://app.localhost/evil"],
    ["an opaque origin", "null"],
    ["an absent Origin header", ""],
  ])("refuses %s", (_label, origin) => {
    expect(isAllowedCorsOrigin(origin, [])).toBe(false);
  });
});
