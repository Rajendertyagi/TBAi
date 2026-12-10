/**
 * `mcpContentToText` structuredContent handling (MCP SDK 2.5.0 upgrade).
 *
 * Behavior rule (dependency-upgrade-plan §6.1): `content` remains the source
 * of truth when present — including authored text alongside
 * `structuredContent` (the `everything-server` echo fixture shape). Fall back
 * to `structuredContent` (JSON-stringified) ONLY when `content` is absent or
 * an empty array. Never drop authored text, never double-count.
 *
 * The 2.5.0 SDK server synthesizes a text block from `structuredContent`
 * only when `content` is absent, and external servers may not synthesize at
 * all — so the client-side fallback here is what guarantees structured-only
 * results reach the model as text.
 */
import { describe, it, expect } from "bun:test";
import { mcpContentToText } from "@/services/mcp/tool-content.ts";

describe("mcpContentToText structuredContent fallback (SDK 2.5.0)", () => {
  it("(a) structuredContent only: JSON-stringifies structuredContent", () => {
    const res = { structuredContent: { echoed: "hi" } };
    expect(mcpContentToText(res)).toBe('{"echoed":"hi"}');
  });

  it("(b) structuredContent + text content: authored text wins, structuredContent is not appended", () => {
    const res = {
      content: [{ type: "text", text: "authored summary" }],
      structuredContent: { value: 42 },
    };
    const text = mcpContentToText(res);
    expect(text).toBe("authored summary");
    expect(text).not.toContain("42");
  });

  it("(c) structuredContent + content: []: falls back to structuredContent", () => {
    const res = { content: [], structuredContent: { echoed: "hi" } };
    expect(mcpContentToText(res)).toBe('{"echoed":"hi"}');
  });

  it("(d) text content + structuredContent together (everything-server echo shape): authored text exactly once, no JSON double-count", () => {
    // Mirrors tests/fixtures/everything-server.ts echo tool: content text is
    // the input text, structuredContent is { echoed: <same text> }. The
    // existing integration assertions (mcp-v2.test.ts) expect the bridged
    // tool result to contain the input text — it must appear exactly once
    // and never as serialized structuredContent.
    const res = {
      content: [{ type: "text", text: "hello" }],
      structuredContent: { echoed: "hello" },
    };
    const text = mcpContentToText(res);
    expect(text).toBe("hello");
    expect(text).not.toContain("echoed");
  });
});

describe("mcpContentToText structuredContent edge semantics (defensive)", () => {
  // Per spec, structuredContent is an object. The shapes below are
  // out-of-spec inputs; these tests pin the defensive representation the
  // fallback produces for them (JSON.stringify of the value as-is) so a
  // future refactor cannot silently change them to "" or drop them.
  it('structuredContent null: returns the JSON literal "null" when content is absent or empty', () => {
    expect(mcpContentToText({ structuredContent: null })).toBe("null");
    expect(mcpContentToText({ content: [], structuredContent: null })).toBe("null");
  });

  it('structuredContent falsy scalars (0, false, ""): returns their JSON form, not an empty string', () => {
    // The fallback guard is `structuredContent !== undefined`, not
    // truthiness: a present-but-falsy payload is still data and must not be
    // swallowed into "".
    expect(mcpContentToText({ structuredContent: 0 })).toBe("0");
    expect(mcpContentToText({ structuredContent: false })).toBe("false");
    expect(mcpContentToText({ structuredContent: "" })).toBe('""');
    expect(mcpContentToText({ content: [], structuredContent: 0 })).toBe("0");
    expect(mcpContentToText({ content: [], structuredContent: false })).toBe("false");
    expect(mcpContentToText({ content: [], structuredContent: "" })).toBe('""');
  });
});

describe("mcpContentToText pre-existing shapes (no regression)", () => {
  it("empty content without structuredContent stays empty", () => {
    expect(mcpContentToText({ content: [] })).toBe("");
  });

  it("text-only content flattens blocks joined by newline", () => {
    const res = {
      content: [
        { type: "text", text: "one" },
        { type: "text", text: "two" },
      ],
    };
    expect(mcpContentToText(res)).toBe("one\ntwo");
  });

  it("resource blocks are JSON-stringified, not dropped", () => {
    const res = { content: [{ type: "resource", resource: { uri: "fixture://x" } }] };
    expect(mcpContentToText(res)).toBe('{"uri":"fixture://x"}');
  });

  it("non-object results fall through to String()", () => {
    expect(mcpContentToText("plain")).toBe("plain");
    expect(mcpContentToText(null)).toBe("");
    expect(mcpContentToText(undefined)).toBe("");
  });

  it("object without content or structuredContent stringifies the whole result (legacy path)", () => {
    expect(mcpContentToText({ other: 1 })).toBe('{"other":1}');
  });
});
