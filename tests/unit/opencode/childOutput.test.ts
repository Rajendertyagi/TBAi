/**
 * Managed-child output handling for exit diagnostics (P4 Option B).
 *
 * The endpoint no longer comes from the child's stdout announcement — the
 * `--service` server registers it in its profile file and the manager
 * discovers it. What remains here is the diagnostic tail hygiene: lines are
 * split whole and a server-generated password is redacted before retention,
 * so a secret can never be kept as a fragment.
 */
import { describe, expect, it } from "bun:test";

import {
  redactServerAnnouncementLine,
  splitCompleteLines,
} from "@/services/opencode/serverManager.ts";

describe("splitCompleteLines", () => {
  it("returns complete lines and the unterminated rest", () => {
    expect(splitCompleteLines("a\nb\nc")).toEqual({ lines: ["a", "b"], rest: "c" });
  });

  it("strips a trailing carriage return", () => {
    expect(splitCompleteLines("a\r\n").lines).toEqual(["a"]);
  });
});

describe("password redaction", () => {
  it("redacts a server-generated password but keeps the line", () => {
    const redacted = redactServerAnnouncementLine("server password tbai-super-secret");
    expect(redacted).toBe("server password [redacted]");
    expect(redacted).not.toContain("tbai-super-secret");
  });

  it("leaves an ordinary line untouched", () => {
    const line = "server listening on http://127.0.0.1:4096";
    expect(redactServerAnnouncementLine(line)).toBe(line);
  });
});
