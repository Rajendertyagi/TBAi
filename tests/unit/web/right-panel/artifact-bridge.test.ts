/**
 * The parent half of the Artifact sandbox bridge (P4a-3).
 *
 * Proven here: a message is trusted only when it comes from the iframe's live
 * contentWindow AND carries the current per-render token (origin is never
 * consulted - the sandbox is opaque); malformed payloads are dropped, not
 * coerced; text and stacks are bounded; and the log is a ring buffer with a
 * hard cap.
 */
import { describe, expect, it } from "bun:test";
import {
  appendArtifactBridgeEntry,
  EMPTY_ARTIFACT_BRIDGE_LOG,
  parseArtifactBridgeMessage,
  type ArtifactBridgeLog,
} from "@web/features/right-panel/artifact/artifactBridge";
import {
  ARTIFACT_BRIDGE_MAX_ENTRIES,
  ARTIFACT_BRIDGE_MAX_ENTRY_CHARS,
  ARTIFACT_BRIDGE_MAX_STACK_CHARS,
} from "@web/features/right-panel/artifact/limits";

const SOURCE_WINDOW = { name: "iframe-window" };
const TOKEN = "render-token";
const EXPECTED = { sourceWindow: SOURCE_WINDOW, token: TOKEN };

function message(overrides: Record<string, unknown> = {}, payload: Record<string, unknown> = {}) {
  return {
    source: SOURCE_WINDOW,
    data: {
      token: TOKEN,
      type: "console",
      payload: { level: "error", text: "boom", ...payload },
      ...overrides,
    },
  };
}

describe("parseArtifactBridgeMessage", () => {
  it("accepts a console message from the current iframe and token", () => {
    expect(parseArtifactBridgeMessage(message(), EXPECTED)).toEqual({
      type: "console",
      level: "error",
      text: "boom",
      stack: null,
      line: null,
      column: null,
    });
  });

  it("accepts an error message with its stack and position", () => {
    const parsed = parseArtifactBridgeMessage(
      message(
        { type: "error" },
        { text: "ReferenceError: x", stack: "at foo (a.html:2:3)", line: 2, column: 3 },
      ),
      EXPECTED,
    );
    expect(parsed).toEqual({
      type: "error",
      level: null,
      text: "ReferenceError: x",
      stack: "at foo (a.html:2:3)",
      line: 2,
      column: 3,
    });
  });

  it("rejects a message from another window", () => {
    expect(
      parseArtifactBridgeMessage({ ...message(), source: { name: "other" } }, EXPECTED),
    ).toBeNull();
    expect(parseArtifactBridgeMessage({ ...message(), source: null }, EXPECTED)).toBeNull();
  });

  it("rejects a stale or wrong token", () => {
    expect(parseArtifactBridgeMessage(message({ token: "old-token" }), EXPECTED)).toBeNull();
    expect(parseArtifactBridgeMessage(message({ token: undefined }), EXPECTED)).toBeNull();
  });

  it("rejects everything while nothing is rendered", () => {
    expect(parseArtifactBridgeMessage(message(), { sourceWindow: null, token: TOKEN })).toBeNull();
    expect(
      parseArtifactBridgeMessage(message(), { sourceWindow: SOURCE_WINDOW, token: null }),
    ).toBeNull();
  });

  it("rejects malformed payloads instead of coercing them", () => {
    expect(parseArtifactBridgeMessage(message({ type: "log" }), EXPECTED)).toBeNull();
    expect(parseArtifactBridgeMessage(message({ payload: null }), EXPECTED)).toBeNull();
    expect(parseArtifactBridgeMessage(message({}, { text: 42 }), EXPECTED)).toBeNull();
    expect(parseArtifactBridgeMessage(message({}, { text: "" }), EXPECTED)).toBeNull();
    // console requires a known level; error carries none.
    expect(parseArtifactBridgeMessage(message({}, { level: "log" }), EXPECTED)).toBeNull();
    expect(parseArtifactBridgeMessage(message({}, { level: undefined }), EXPECTED)).toBeNull();
    expect(
      parseArtifactBridgeMessage(message({ type: "error" }, { level: "error" }), EXPECTED)?.level,
    ).toBeNull();
    // Non-finite positions are dropped, not rendered as NaN.
    expect(
      parseArtifactBridgeMessage(message({}, { line: Number.NaN, column: -1 }), EXPECTED),
    ).toMatchObject({ line: null, column: null });
  });

  it("bounds entry text and stack through the shared text budget", () => {
    const parsed = parseArtifactBridgeMessage(
      message({ type: "error" }, { text: "x".repeat(50_000), stack: "s".repeat(50_000) }),
      EXPECTED,
    )!;
    expect(parsed.text.length).toBe(ARTIFACT_BRIDGE_MAX_ENTRY_CHARS);
    expect(parsed.stack!.length).toBe(ARTIFACT_BRIDGE_MAX_STACK_CHARS);
  });
});

describe("appendArtifactBridgeEntry", () => {
  const entry = {
    type: "console" as const,
    level: "warn" as const,
    text: "t",
    stack: null,
    line: null,
    column: null,
  };

  it("numbers entries monotonically", () => {
    let log: ArtifactBridgeLog = EMPTY_ARTIFACT_BRIDGE_LOG;
    log = appendArtifactBridgeEntry(log, entry);
    log = appendArtifactBridgeEntry(log, entry);
    expect(log.entries.map((e) => e.seq)).toEqual([1, 2]);
    expect(log.dropped).toBe(0);
  });

  it("keeps the newest entries when the cap is exceeded", () => {
    let log: ArtifactBridgeLog = EMPTY_ARTIFACT_BRIDGE_LOG;
    for (let index = 0; index < ARTIFACT_BRIDGE_MAX_ENTRIES + 30; index++) {
      log = appendArtifactBridgeEntry(log, { ...entry, text: `entry-${index}` });
    }
    expect(log.entries).toHaveLength(ARTIFACT_BRIDGE_MAX_ENTRIES);
    expect(log.dropped).toBe(30);
    expect(log.entries[0]!.text).toBe("entry-30");
    expect(log.entries[log.entries.length - 1]!.text).toBe(
      `entry-${ARTIFACT_BRIDGE_MAX_ENTRIES + 29}`,
    );
    expect(log.entries.map((e) => e.seq)).toEqual(
      Array.from({ length: ARTIFACT_BRIDGE_MAX_ENTRIES }, (_, index) => index + 31),
    );
  });

  it("honours a smaller explicit cap", () => {
    let log: ArtifactBridgeLog = EMPTY_ARTIFACT_BRIDGE_LOG;
    for (let index = 0; index < 5; index++) {
      log = appendArtifactBridgeEntry(log, { ...entry, text: `e${index}` }, 2);
    }
    expect(log.entries.map((e) => e.text)).toEqual(["e3", "e4"]);
    expect(log.dropped).toBe(3);
  });
});
