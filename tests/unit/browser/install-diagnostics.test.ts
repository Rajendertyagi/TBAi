/**
 * Install diagnostics for the external Agent Browser CLI.
 *
 * The CLI is a fake runner, so every state is exercised deterministically and
 * no browser is launched. The central security assertion: doctor's free-form
 * messages carry host paths, and none of them may survive into the typed
 * diagnostic the UI renders.
 */
import { describe, expect, it } from "bun:test";
import type { BrowserCommandInvocation, BrowserCommandRunner } from "@/services/browser.ts";
import {
  BROWSER_DOCTOR_TIMEOUT_MS,
  inspectBrowserInstall,
  parseDoctorChecks,
  parseDoctorVersion,
} from "@/services/browser/diagnostics.ts";

const BINARY_PATH = "C:\\tools\\agent-browser.exe";

function reportOf(checks: Array<Record<string, unknown>>, success = true): string {
  return JSON.stringify({
    checks,
    fixed: [],
    success,
    summary: {
      fail: checks.filter((check) => check.status === "fail").length,
      pass: checks.filter((check) => check.status === "pass").length,
      warn: 0,
    },
  });
}

function runnerReturning(stdout: string, exitCode: number | null = 0): BrowserCommandRunner {
  return async () => ({ exitCode, stdout, stderr: "" });
}

const CHROME_PASS = {
  category: "Chrome",
  id: "chrome.installed",
  message: "159.0 at C:\\Users\\someone\\.agent-browser\\chrome.exe",
  status: "pass",
};
const VERSION_PASS = {
  category: "Environment",
  id: "env.version",
  message: "CLI version 0.45.1 (windows x86_64)",
  status: "pass",
};

describe("inspectBrowserInstall", () => {
  it("reports a missing CLI with an actionable hint and never runs doctor", async () => {
    let ran = false;
    const diagnostic = await inspectBrowserInstall({
      which: () => null,
      runCli: async () => {
        ran = true;
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });

    expect(diagnostic.state).toBe("cli_missing");
    expect(diagnostic.message).toContain("agent-browser");
    expect(diagnostic.installHint).toContain("npm i -g agent-browser");
    expect(diagnostic.checks).toEqual([]);
    expect(diagnostic.version).toBeNull();
    expect(ran).toBe(false);
  });

  it("reports ready and keeps host paths out of the result", async () => {
    const diagnostic = await inspectBrowserInstall({
      which: () => BINARY_PATH,
      runCli: runnerReturning(
        reportOf([
          VERSION_PASS,
          {
            category: "Environment",
            id: "env.home",
            message: "Home directory C:\\Users\\someone",
            status: "pass",
          },
          CHROME_PASS,
        ]),
      ),
    });

    expect(diagnostic.state).toBe("ready");
    expect(diagnostic.version).toBe("0.45.1");
    expect(diagnostic.installHint).toBeNull();
    expect(diagnostic.failedChecks).toEqual([]);
    expect(diagnostic.checks).toHaveLength(3);

    // The binary path and every doctor message (home dir, Chrome path) dropped.
    const serialized = JSON.stringify(diagnostic);
    expect(serialized).not.toContain("agent-browser.exe");
    expect(serialized).not.toContain("someone");
    expect(serialized).not.toContain("chrome.exe");
    for (const check of diagnostic.checks) {
      expect(Object.keys(check).sort()).toEqual(["category", "fix", "id", "status"]);
    }
  });

  it("classifies a failing Chrome check as chrome_missing", async () => {
    const diagnostic = await inspectBrowserInstall({
      which: () => BINARY_PATH,
      runCli: runnerReturning(
        reportOf(
          [
            VERSION_PASS,
            {
              category: "Chrome",
              id: "chrome.installed",
              message: "Chrome not found",
              status: "fail",
            },
          ],
          false,
        ),
        1,
      ),
    });

    expect(diagnostic.state).toBe("chrome_missing");
    expect(diagnostic.installHint).toBe("agent-browser install");
    expect(diagnostic.failedChecks).toEqual(["chrome.installed"]);
    expect(diagnostic.exitCode).toBe(1);
  });

  it("classifies a non-Chrome doctor failure as doctor_failed", async () => {
    const diagnostic = await inspectBrowserInstall({
      which: () => BINARY_PATH,
      runCli: runnerReturning(
        reportOf(
          [
            VERSION_PASS,
            { category: "Daemons", id: "daemon.active", message: "stale", status: "fail" },
          ],
          false,
        ),
        1,
      ),
    });

    expect(diagnostic.state).toBe("doctor_failed");
    expect(diagnostic.installHint).toBe("agent-browser doctor --fix");
    expect(diagnostic.failedChecks).toEqual(["daemon.active"]);
  });

  it("keeps a Chrome warning as doctor_failed when another check failed", async () => {
    const diagnostic = await inspectBrowserInstall({
      which: () => BINARY_PATH,
      runCli: runnerReturning(
        reportOf(
          [
            { category: "Chrome", id: "chrome.installed", message: "slow", status: "warn" },
            { category: "Daemons", id: "daemon.active", message: "stale", status: "fail" },
          ],
          false,
        ),
        1,
      ),
    });

    expect(diagnostic.state).toBe("doctor_failed");
  });

  it("never reports ready from unreadable output", async () => {
    const diagnostic = await inspectBrowserInstall({
      which: () => BINARY_PATH,
      runCli: runnerReturning("not json", 0),
    });
    expect(diagnostic.state).toBe("doctor_failed");
    expect(diagnostic.checks).toEqual([]);
  });

  it("turns a thrown CLI error into doctor_failed instead of throwing", async () => {
    const diagnostic = await inspectBrowserInstall({
      which: () => BINARY_PATH,
      runCli: async () => {
        throw new Error("spawn EACCES");
      },
    });
    expect(diagnostic.state).toBe("doctor_failed");
    expect(diagnostic.exitCode).toBeNull();
  });

  it("runs the requested doctor argv with a bounded timeout", async () => {
    let seenArgs: string[] = [];
    let seen: BrowserCommandInvocation | null = null;
    await inspectBrowserInstall({
      which: () => BINARY_PATH,
      doctorArgs: ["doctor", "--offline", "--quick", "--json"],
      runCli: async (args, invocation) => {
        seenArgs = args;
        seen = invocation;
        return { exitCode: 0, stdout: reportOf([VERSION_PASS, CHROME_PASS]), stderr: "" };
      },
    });

    expect(seenArgs).toEqual(["doctor", "--offline", "--quick", "--json"]);
    expect(seen?.timeoutMs).toBe(BROWSER_DOCTOR_TIMEOUT_MS);
    expect(seen?.env.AGENT_BROWSER_NAMESPACE).toBeString();
  });
});

describe("doctor report parsing", () => {
  it("keeps stable fields and bounds fix text", () => {
    const checks = parseDoctorChecks({
      checks: [
        { id: "a", category: "Cat", status: "pass", message: "m", fix: "do it" },
        { id: "b", status: "fail", fix: "x".repeat(1000) },
        { noId: true },
        "garbage",
      ],
    });

    expect(checks).toEqual([
      { id: "a", category: "Cat", status: "pass", fix: "do it" },
      { id: "b", category: null, status: "fail", fix: "x".repeat(300) },
    ]);
  });

  it("extracts the CLI version only from env.version", () => {
    expect(parseDoctorVersion({ checks: [VERSION_PASS] })).toBe("0.45.1");
    expect(
      parseDoctorVersion({ checks: [{ id: "env.home", message: "CLI version 9" }] }),
    ).toBeNull();
    expect(parseDoctorVersion(null)).toBeNull();
  });
});
