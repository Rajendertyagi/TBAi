/**
 * Real-CLI install diagnostics.
 *
 * Runs `agent-browser doctor --offline --quick --json` through the production
 * diagnostic path and asserts the typed contract. Skips itself where the CLI
 * is not installed, so CI without a browser stays green.
 */
import { describe, expect, it } from "bun:test";
import { inspectBrowserInstall } from "@/services/browser/diagnostics.ts";

const agentBrowserOnPath = Bun.which("agent-browser") !== null;

describe.skipIf(!agentBrowserOnPath)("real agent-browser install diagnostics", () => {
  it("returns a typed diagnostic with stable check fields", async () => {
    const diagnostic = await inspectBrowserInstall({
      doctorArgs: ["doctor", "--offline", "--quick", "--json"],
    });

    expect(["ready", "chrome_missing", "doctor_failed"]).toContain(diagnostic.state);
    expect(diagnostic.checks.length).toBeGreaterThan(0);
    expect(diagnostic.version).toBeString();
    for (const check of diagnostic.checks) {
      expect(Object.keys(check).sort()).toEqual(["category", "fix", "id", "status"]);
    }
  }, 120_000);
});
