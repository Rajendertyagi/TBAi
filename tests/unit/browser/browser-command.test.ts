/**
 * Typed browser command construction and result shaping.
 *
 * The argv is the security boundary (no model-supplied flags, no second
 * command), so it is asserted exactly: read commands that return page content
 * must carry the native `--content-boundaries` flag, and nothing else gains
 * one. Result shaping is asserted for the screenshot contract: the CLI's host
 * path is registered with the media store and scrubbed from stdout.
 */
import { afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  browserResultFromCommand,
  buildBrowserActionCommand,
  buildBrowserReadCommand,
} from "@/services/browser.ts";

const PNG_PREFIX = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tbai-browser-command-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("buildBrowserReadCommand", () => {
  it("adds --content-boundaries to snapshot, get and extract", () => {
    expect(buildBrowserReadCommand({ action: "snapshot" })).toEqual([
      "snapshot",
      "--content-boundaries",
    ]);
    expect(buildBrowserReadCommand({ action: "get" })).toEqual(["get", "--content-boundaries"]);
    // The prompt is positional: the flag stays before it.
    expect(buildBrowserReadCommand({ action: "extract", prompt: "summarize" })).toEqual([
      "extract",
      "--content-boundaries",
      "summarize",
    ]);
  });

  it("leaves open and screenshot without the flag", () => {
    expect(buildBrowserReadCommand({ action: "open", url: "localhost:3000" })).toEqual([
      "open",
      "http://localhost:3000",
    ]);
    expect(buildBrowserReadCommand({ action: "screenshot" })).toEqual(["screenshot"]);
  });

  it("still refuses a non-http(s) open before anything spawns", () => {
    expect(() => buildBrowserReadCommand({ action: "open", url: "file:///secret" })).toThrow(
      /http\(s\)/,
    );
  });
});

describe("buildBrowserActionCommand", () => {
  it("builds the fixed action argv", () => {
    expect(buildBrowserActionCommand({ action: "click", ref: "e1" })).toEqual(["click", "e1"]);
    expect(buildBrowserActionCommand({ action: "fill", ref: "e1", text: "hi" })).toEqual([
      "fill",
      "e1",
      "hi",
    ]);
    expect(buildBrowserActionCommand({ action: "press", key: "Enter" })).toEqual([
      "press",
      "Enter",
    ]);
    expect(buildBrowserActionCommand({ action: "act", prompt: "do it" })).toEqual(["act", "do it"]);
  });
});

describe("browserResultFromCommand", () => {
  it("shapes a plain result and reports ok from the exit code", () => {
    expect(
      browserResultFromCommand("snapshot", { exitCode: 0, stdout: "tree", stderr: "" }),
    ).toEqual({ action: "snapshot", ok: true, exitCode: 0, stdout: "tree", stderr: "" });
    expect(
      browserResultFromCommand("snapshot", { exitCode: 1, stdout: "", stderr: "bad" }),
    ).toMatchObject({ ok: false, exitCode: 1 });
  });

  it("registers a screenshot and scrubs the host path from stdout", () => {
    const dir = tempDir();
    const file = path.join(dir, "capture.png");
    fs.writeFileSync(file, new Uint8Array(PNG_PREFIX));

    const result = browserResultFromCommand("screenshot", {
      exitCode: 0,
      stdout: `Saved ${file}\n`,
      stderr: "",
    });

    expect(result.screenshot).toMatchObject({ mimeType: "image/png", bytes: PNG_PREFIX.length });
    expect(result.screenshot?.screenshotId).toBeString();
    expect(result.stdout).not.toContain(dir);
    expect(JSON.stringify(result)).not.toContain("capture.png");
  });

  it("scrubs the path even when the file is refused", () => {
    const dir = tempDir();
    const file = path.join(dir, "not-an-image.png");
    fs.writeFileSync(file, "plain text");

    const result = browserResultFromCommand("screenshot", {
      exitCode: 0,
      stdout: `${file}\n`,
      stderr: "",
    });

    expect(result.screenshot).toBeUndefined();
    expect(result.stdout).not.toContain(dir);
  });
});
