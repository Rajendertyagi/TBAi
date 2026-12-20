/**
 * The packaged CSP, parsed and asserted token by token.
 *
 * `src-tauri/tauri.conf.json` is the policy the packaged WebView2 enforces. A
 * missing token is a runtime failure neither typecheck nor a dev-server test
 * can see, because the dev page is not served under it. G1
 * (`bun run verify:packaged-origin`, gated on tauri-driver + msedgedriver) is
 * what confirms the policy live; these assertions pin its content without a
 * driver.
 *
 * Required by the P3 surfaces (plan §5.6 relay contract, §6 P3c):
 *
 *  - Browser relay WebSocket: `connect-src` allows
 *    `ws://127.0.0.1:* ws://localhost:*` (plus the existing `http` loopback
 *    pair the API is served on);
 *  - Artifact iframe (sandboxed `srcDoc`): `frame-src 'self' blob: data:`;
 *  - Artifact sandbox content (P4a delta, plan §5.7): `https:` in
 *    `script-src`, `style-src` and `font-src`, so AI-generated HTML can load
 *    external CDN scripts/styles/fonts. The srcdoc iframe inherits this
 *    policy; the packaged WebView2 proof of it remains an open gate.
 *  - Offline React preview modules (P4b delta, plan P4b-3):
 *    `http://127.0.0.1:* http://localhost:* blob:` in `script-src`. The
 *    import map resolves every preview module to a loopback preview-lib URL,
 *    and the bootstrap imports the transpiled module from a Blob URL created
 *    inside the sandbox. `unsafe-eval` is never part of the policy.
 *  - screenshot media route `/api/workbench/screenshots/:id`: `img-src`
 *    allows `http://127.0.0.1:* http://localhost:*`.
 *
 * The CSP is PARSED - directives into a list, sources into tokens - so
 * reordering, re-wrapping or re-spacing cannot satisfy or break these checks,
 * while a token changed to another origin does fail.
 */
import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import { repoPath } from "../../helpers/repo-root.ts";

const TAURI_CONFIG = repoPath("src-tauri", "tauri.conf.json");

interface TauriConfig {
  app?: { security?: { csp?: unknown } };
}

/** The `csp` string from the packaged configuration; a missing one is a failure. */
function readCsp(): string {
  const config = JSON.parse(fs.readFileSync(TAURI_CONFIG, "utf8")) as TauriConfig;
  const csp = config.app?.security?.csp;
  if (typeof csp !== "string" || csp.trim().length === 0) {
    throw new Error(`${TAURI_CONFIG} declares no app.security.csp string`);
  }
  return csp;
}

const CSP = readCsp();

/** One directive name and its sources, in policy order. */
interface Directive {
  readonly name: string;
  readonly sources: readonly string[];
}

/** Splits a CSP string into directives; formatting and order carry no meaning. */
function parseCsp(csp: string): Directive[] {
  const directives: Directive[] = [];
  for (const part of csp.split(";")) {
    const tokens = part
      .trim()
      .split(/\s+/)
      .filter((token) => token.length > 0);
    const [name, ...sources] = tokens;
    if (name !== undefined) directives.push({ name, sources });
  }
  return directives;
}

const DIRECTIVES = parseCsp(CSP);

/**
 * The complete policy, directive by directive.
 *
 * Order and spacing carry no meaning in CSP, so the assertions compare sorted
 * token sets: a reordered or re-wrapped policy still passes, while a token
 * that was added, removed or changed to another origin fails. Every directive
 * is listed here on purpose - a new directive is a policy change and must be
 * reviewed, not slip in beside the pinned ones.
 */
const EXPECTED_SOURCES: Readonly<Record<string, readonly string[]>> = {
  "default-src": ["'self'"],
  // P4a https: (CDN HTML artifacts) + P4b loopback/blob: (offline React
  // preview modules and the sandbox's own Blob-URL bootstrap import).
  "script-src": [
    "'self'",
    "'unsafe-inline'",
    "https:",
    "http://127.0.0.1:*",
    "http://localhost:*",
    "blob:",
  ],
  "style-src": ["'self'", "'unsafe-inline'", "https:"],
  "font-src": ["'self'", "https:"],
  "img-src": ["'self'", "data:", "blob:", "https:", "http://127.0.0.1:*", "http://localhost:*"],
  "connect-src": [
    "'self'",
    "http://127.0.0.1:*",
    "http://localhost:*",
    "ws://127.0.0.1:*",
    "ws://localhost:*",
  ],
  "frame-src": ["'self'", "blob:", "data:"],
};

/** The sources of the single directive with this name. */
function sourcesOf(name: string): readonly string[] {
  const matches = DIRECTIVES.filter((directive) => directive.name === name);
  // A second declaration of the same directive is ignored by the browser, so
  // a "fix" appended after a stale one would change nothing.
  expect(matches).toHaveLength(1);
  return matches[0]?.sources ?? [];
}

/** Asserts the directive exists and carries every required token. */
function expectAllows(name: string, required: readonly string[]): readonly string[] {
  const sources = sourcesOf(name);
  for (const token of required) {
    expect(sources).toContain(token);
  }
  return sources;
}

describe("packaged CSP", () => {
  it("declares every directive at most once", () => {
    const names = DIRECTIVES.map((directive) => directive.name);
    expect(names.length).toBeGreaterThan(0);
    expect(new Set(names).size).toBe(names.length);
  });

  it("lets the Browser relay connect to the loopback WebSocket", () => {
    const sources = expectAllows("connect-src", [
      "'self'",
      // The HTTP API, on whatever port the listener is on.
      "http://127.0.0.1:*",
      "http://localhost:*",
      // The TBAi relay WS - the only WebSocket the renderer talks to.
      "ws://127.0.0.1:*",
      "ws://localhost:*",
    ]);
    // The relay is loopback-scoped: a bare scheme source would allow any host.
    const wsSources = sources.filter((source) => source.startsWith("ws"));
    expect([...wsSources].sort()).toEqual(["ws://127.0.0.1:*", "ws://localhost:*"]);
    expect(sources).not.toContain("*");
  });

  it("lets the Artifact iframe render sandboxed srcDoc content", () => {
    const sources = expectAllows("frame-src", ["'self'", "blob:", "data:"]);
    expect(sources).not.toContain("*");
  });

  it("lets sandboxed Artifacts load CDN scripts, styles and fonts (P4a delta)", () => {
    // A srcDoc iframe inherits the parent's policy, so external CDN assets in
    // AI-generated HTML need these scheme sources in the packaged app too.
    expectAllows("script-src", ["'self'", "'unsafe-inline'", "https:"]);
    expectAllows("style-src", ["'self'", "'unsafe-inline'", "https:"]);
    expectAllows("font-src", ["'self'", "https:"]);
    // Exactly the approved delta for styles and fonts: https: only.
    for (const name of ["style-src", "font-src"]) {
      const schemeSources = sourcesOf(name).filter((source) => source.includes(":"));
      expect(schemeSources).toEqual(["https:"]);
    }
  });

  it("lets the offline preview modules load in script-src (P4b delta)", () => {
    // The React artifact's import map resolves every module to a loopback
    // preview-lib URL, and its bootstrap imports the transpiled module from a
    // Blob URL created INSIDE the sandbox. The srcdoc iframe inherits this
    // policy, so all three sources are required here too.
    const sources = sourcesOf("script-src");
    expect([...sources].sort()).toEqual([...EXPECTED_SOURCES["script-src"]!].sort());
    // Never unsafe-eval: the artifact is transpiled server-side and runs as
    // plain ESM, so an eval allowance would be a different, unapproved trade.
    expect(sources).not.toContain("'unsafe-eval'");
    expect(sources).not.toContain("*");
  });

  it("keeps every directive at its pinned source set", () => {
    // The complete policy, not only the directives with a dedicated test: a
    // token added to (or removed from) any directive fails here.
    const names = DIRECTIVES.map((directive) => directive.name);
    expect([...names].sort()).toEqual(Object.keys(EXPECTED_SOURCES).sort());
    for (const [name, expected] of Object.entries(EXPECTED_SOURCES)) {
      expect([...sourcesOf(name)].sort()).toEqual([...expected].sort());
    }
  });

  it("never allows eval", () => {
    for (const directive of DIRECTIVES) {
      expect(directive.sources).not.toContain("'unsafe-eval'");
    }
  });

  it("lets the screenshot media route load from loopback", () => {
    // GET /api/workbench/screenshots/:id is served by the backend on its
    // loopback port; the packaged page renders it as an <img>.
    expectAllows("img-src", ["http://127.0.0.1:*", "http://localhost:*"]);
  });
});
