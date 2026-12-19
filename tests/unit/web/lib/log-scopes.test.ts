/**
 * Frontend log-scope registry guards.
 *
 * The registry is a vocabulary contract: an unregistered scope still logs, but
 * it fragments the scope tree and is rejected by the backend ingest boundary.
 * `right-panel` was emitted from a dozen call sites while missing from the
 * registry, so these guards pin the registration and scan the right-panel
 * feature's source for any future unregistered scope literal.
 *
 * The two registry copies are deliberately separate modules (the web package
 * has its own tsconfig), so the mirror is asserted here instead of assumed.
 */
import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { CLIENT_LOG_SCOPES as SERVER_CLIENT_LOG_SCOPES } from "@backend/lib/log-scopes";
import { CLIENT_LOG_SCOPES, isKnownClientScope } from "@web/lib/log-scopes";
import { stripComments } from "@web/testing/source-scope";
import { repoPath } from "../../../helpers/repo-root";

/** Every `logger.<level>("scope", ...)` literal in a source file. */
const LOGGER_SCOPE_RE = /logger\.(?:debug|info|warn|error)\(\s*"([^"]+)"/g;

const RIGHT_PANEL_ROOT = repoPath("web", "src", "features", "right-panel");

function rightPanelSourceFiles(dir: string = RIGHT_PANEL_ROOT): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...rightPanelSourceFiles(full));
    else if (/\.tsx?$/.test(entry.name)) files.push(full);
  }
  return files;
}

function loggerScopesIn(source: string): string[] {
  return [...stripComments(source).matchAll(LOGGER_SCOPE_RE)].map((match) => match[1]!);
}

describe("frontend log-scope registry", () => {
  it("registers right-panel on the browser plane", () => {
    expect(CLIENT_LOG_SCOPES).toContain("right-panel");
    expect(isKnownClientScope("right-panel")).toBe(true);
  });

  it("keeps the browser scope mirror in step with the backend ingest list", () => {
    expect([...SERVER_CLIENT_LOG_SCOPES]).toEqual([...CLIENT_LOG_SCOPES]);
  });
});

describe("right-panel logging scopes", () => {
  it("uses only registered scopes at every right-panel logger call site", () => {
    const violations: string[] = [];
    let callSites = 0;
    for (const file of rightPanelSourceFiles()) {
      for (const scope of loggerScopesIn(readFileSync(file, "utf8"))) {
        callSites += 1;
        if (!isKnownClientScope(scope)) {
          violations.push(`${path.relative(RIGHT_PANEL_ROOT, file)}: ${scope}`);
        }
      }
    }
    // A scan that matched nothing would pass vacuously.
    expect(callSites).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });

  it("logs a refused workbench open under a registered scope", () => {
    const source = readFileSync(
      repoPath("web", "src", "features", "right-panel", "state", "workbenchContent.ts"),
      "utf8",
    );
    const scopes = loggerScopesIn(source);
    expect(scopes).toContain("right-panel");
    expect(scopes.every((scope) => isKnownClientScope(scope))).toBe(true);
  });
});
