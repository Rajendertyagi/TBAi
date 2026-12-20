/**
 * Artifact source resolver contract (P4a-0).
 *
 * Pure tests: fence indexing, part-id parsing and the resolve union driven
 * through injected sources - the live cache and the HTTP read are fakes, so no
 * network, no store and no DOM are involved.
 */
import { afterEach, describe, expect, it } from "bun:test";
import type { ArtifactRef } from "@web/features/right-panel/state/rightPanelStore";
import {
  InvalidMessagesPayloadError,
  artifactKindOf,
  parseFencedBlocks,
  parsePartId,
  publishLiveConversationSource,
  resetLiveConversationSourcesForTests,
  resolveArtifactSource,
  storedMessageParts,
  type ArtifactSourceMessage,
  type StoredMessageRow,
} from "@web/features/right-panel/state/artifactSource";
import { ApiError } from "@web/lib/api";

const CONVERSATION = "conv-1";
const MESSAGE = "msg-1";

const MULTI_FENCE_TEXT = [
  "Prose before.",
  "",
  "```ts",
  "const a = 1;",
  "```",
  "",
  "Between blocks.",
  "",
  "```json",
  '{"b":2}',
  "```",
  "",
  "```html",
  "<p>c</p>",
  "```",
  "",
  "Prose after.",
].join("\n");

function ref(partId: string, messageId = MESSAGE): ArtifactRef {
  return { conversationId: CONVERSATION, messageId, partId };
}

/** One stored AI SDK v6 row: `{ role, parts }` minus the id. */
function storedRow(id: string, parts: unknown[], role = "assistant"): StoredMessageRow {
  return { id, content: { role, parts } };
}

const MULTI_ROW = storedRow(MESSAGE, [{ type: "text", text: MULTI_FENCE_TEXT }]);

afterEach(() => {
  resetLiveConversationSourcesForTests();
});

describe("parseFencedBlocks", () => {
  it("indexes fences in document order with language and body", () => {
    const blocks = parseFencedBlocks(MULTI_FENCE_TEXT);
    expect(blocks.map((block) => block.index)).toEqual([0, 1, 2]);
    expect(blocks.map((block) => block.language)).toEqual(["ts", "json", "html"]);
    expect(blocks.map((block) => block.source)).toEqual(["const a = 1;", '{"b":2}', "<p>c</p>"]);
  });

  it("keeps a longer closing fence and tilde fences", () => {
    const blocks = parseFencedBlocks(
      ["````md", "```", "inner", "```", "````", "~~~py", "x", "~~~"].join("\n"),
    );
    expect(blocks).toHaveLength(2);
    expect(blocks[0].language).toBe("md");
    expect(blocks[0].source).toBe("```\ninner\n```");
    expect(blocks[1].language).toBe("py");
    expect(blocks[1].source).toBe("x");
  });

  it("counts an unterminated fence with the remaining lines as source", () => {
    const blocks = parseFencedBlocks("```ts\nconst a = 1;\nconst b = 2;");
    expect(blocks).toHaveLength(1);
    expect(blocks[0].source).toBe("const a = 1;\nconst b = 2;");
  });

  it("ignores indented code and a backtick info string containing a backtick", () => {
    expect(parseFencedBlocks("    ```ts\n    x\n    ```")).toHaveLength(0);
    expect(parseFencedBlocks("```a`b\nx")).toHaveLength(0);
  });

  it("indexes a fence inside a blockquote", () => {
    const blocks = parseFencedBlocks("> ```ts\n> const a = 1;\n> ```");
    expect(blocks).toHaveLength(1);
    expect(blocks[0].source).toBe("const a = 1;");
  });
});

describe("parsePartId", () => {
  it("accepts only <digits>:<digits>", () => {
    expect(parsePartId("0:0")).toEqual({ partIndex: 0, fenceIndex: 0 });
    expect(parsePartId("12:3")).toEqual({ partIndex: 12, fenceIndex: 3 });
    for (const bad of ["", "0", "0:", ":1", "0:1:2", "-1:0", "a:b", "0.5:1"]) {
      expect(parsePartId(bad)).toBeNull();
    }
  });
});

describe("storedMessageParts", () => {
  it("drops step-start so the part index matches the runtime's", () => {
    const parts = storedMessageParts({
      role: "assistant",
      parts: [
        { type: "step-start" },
        { type: "text", text: "a" },
        { type: "tool-call", toolCallId: "t1" },
        { type: "text", text: "b" },
      ],
    });
    expect(parts).toEqual([
      { type: "text", text: "a" },
      { type: "tool-call" },
      { type: "text", text: "b" },
    ]);
  });

  it("reads nothing from a malformed content payload", () => {
    for (const bad of [null, "text", 42, { parts: "nope" }, { role: "assistant" }]) {
      expect(storedMessageParts(bad)).toEqual([]);
    }
  });
});

describe("artifactKindOf", () => {
  it("maps known fence languages and falls back to code", () => {
    expect(artifactKindOf("html")).toBe("html");
    expect(artifactKindOf("HTM")).toBe("html");
    expect(artifactKindOf("svg")).toBe("svg");
    expect(artifactKindOf("md")).toBe("markdown");
    expect(artifactKindOf("json")).toBe("json");
    expect(artifactKindOf("mermaid")).toBe("mermaid");
    for (const other of ["", "ts", "bash", "diff"]) expect(artifactKindOf(other)).toBe("code");
  });

  it("routes only the JSX dialect to the React sandbox", () => {
    expect(artifactKindOf("tsx")).toBe("tsx");
    expect(artifactKindOf("TSX")).toBe("tsx");
    expect(artifactKindOf("jsx")).toBe("jsx");
    // Plain TypeScript/JavaScript is not a component module: it stays code.
    expect(artifactKindOf("ts")).toBe("code");
    expect(artifactKindOf("js")).toBe("code");
    expect(artifactKindOf("mjs")).toBe("code");
  });
});

describe("resolveArtifactSource", () => {
  it("locates each fence of a multi-fence message by index", async () => {
    const fetchMessages = async () => [MULTI_ROW];
    const expected = [
      { partId: "0:0", kind: "code" as const, language: "ts", source: "const a = 1;" },
      { partId: "0:1", kind: "json" as const, language: "json", source: '{"b":2}' },
      { partId: "0:2", kind: "html" as const, language: "html", source: "<p>c</p>" },
    ];
    for (const entry of expected) {
      const result = await resolveArtifactSource(ref(entry.partId), { fetchMessages });
      expect(result).toEqual({
        status: "ok",
        kind: entry.kind,
        language: entry.language,
        source: entry.source,
      });
    }
  });

  it("reports conversation_missing on a confirmed 404", async () => {
    const result = await resolveArtifactSource(ref("0:0"), {
      fetchMessages: async () => {
        throw new ApiError("Conversation not found", 404);
      },
    });
    expect(result).toEqual({ status: "unavailable", reason: "conversation_missing" });
  });

  it("reports message_missing, part_missing, non_text_part and fence_out_of_range", async () => {
    const rows = [
      storedRow("msg-other", [{ type: "text", text: MULTI_FENCE_TEXT }]),
      storedRow("msg-tool", [
        { type: "tool-call", toolCallId: "t1", toolName: "read", input: {} },
        { type: "text", text: MULTI_FENCE_TEXT },
      ]),
      MULTI_ROW,
    ];
    const fetchMessages = async () => rows;

    expect(await resolveArtifactSource(ref("0:0", "msg-nope"), { fetchMessages })).toEqual({
      status: "unavailable",
      reason: "message_missing",
    });
    expect(await resolveArtifactSource(ref("9:0"), { fetchMessages })).toEqual({
      status: "unavailable",
      reason: "part_missing",
    });
    // Malformed part ids name no part at all.
    expect(await resolveArtifactSource(ref("not-a-part"), { fetchMessages })).toEqual({
      status: "unavailable",
      reason: "part_missing",
    });
    expect(await resolveArtifactSource(ref("0:0", "msg-tool"), { fetchMessages })).toEqual({
      status: "unavailable",
      reason: "non_text_part",
    });
    expect(await resolveArtifactSource(ref("0:3"), { fetchMessages })).toEqual({
      status: "unavailable",
      reason: "fence_out_of_range",
    });
  });

  it("honors the step-start filter when indexing stored parts", async () => {
    const rows = [
      storedRow(MESSAGE, [{ type: "step-start" }, { type: "text", text: MULTI_FENCE_TEXT }]),
    ];
    const result = await resolveArtifactSource(ref("0:2"), { fetchMessages: async () => rows });
    expect(result).toMatchObject({ status: "ok", kind: "html", source: "<p>c</p>" });
  });

  it("reports fetch_failed and invalid_response for unreadable answers", async () => {
    expect(
      await resolveArtifactSource(ref("0:0"), {
        fetchMessages: async () => {
          throw new Error("network down");
        },
      }),
    ).toEqual({ status: "error", reason: "fetch_failed" });
    expect(
      await resolveArtifactSource(ref("0:0"), {
        fetchMessages: async () => {
          throw new InvalidMessagesPayloadError();
        },
      }),
    ).toEqual({ status: "error", reason: "invalid_response" });
  });

  it("prefers the live cache while the message is mounted", async () => {
    let fetches = 0;
    const liveMessages: ArtifactSourceMessage[] = [
      { id: MESSAGE, parts: [{ type: "text", text: MULTI_FENCE_TEXT }] },
    ];
    publishLiveConversationSource(CONVERSATION, { messages: () => liveMessages });

    const result = await resolveArtifactSource(ref("0:1"), {
      fetchMessages: async () => {
        fetches += 1;
        return [];
      },
    });

    expect(result).toMatchObject({ status: "ok", kind: "json", source: '{"b":2}' });
    expect(fetches).toBe(0);
  });

  it("falls back to the stored conversation when the live window lacks the message", async () => {
    publishLiveConversationSource(CONVERSATION, {
      messages: () => [{ id: "msg-newer", parts: [{ type: "text", text: "other" }] }],
    });
    const asked: string[] = [];

    const result = await resolveArtifactSource(ref("0:0"), {
      fetchMessages: async (conversationId) => {
        asked.push(conversationId);
        return [MULTI_ROW];
      },
    });

    expect(result).toMatchObject({ status: "ok", source: "const a = 1;" });
    expect(asked).toEqual([CONVERSATION]);
  });

  it("reports a running text part as streaming, and a settled one without the flag", async () => {
    const liveMessages: ArtifactSourceMessage[] = [
      {
        id: MESSAGE,
        parts: [
          {
            type: "text",
            text: "```html\n<p>half",
            status: "running",
          },
        ],
      },
    ];
    publishLiveConversationSource(CONVERSATION, { messages: () => liveMessages });

    const running = await resolveArtifactSource(ref("0:0"), { fetchMessages: async () => [] });
    expect(running).toMatchObject({ status: "ok", kind: "html", streaming: true });

    // A settled part (no status, or complete) carries no streaming flag.
    liveMessages[0] = { id: MESSAGE, parts: [{ type: "text", text: "```html\n<p>done</p>\n```" }] };
    const settled = await resolveArtifactSource(ref("0:0"), { fetchMessages: async () => [] });
    expect(settled).toMatchObject({ status: "ok", source: "<p>done</p>" });
    expect(settled).not.toHaveProperty("streaming");
  });

  it("stops using a withdrawn live source", async () => {
    const dispose = publishLiveConversationSource(CONVERSATION, {
      messages: () => [{ id: MESSAGE, parts: [{ type: "text", text: "```ts\nlive\n```" }] }],
    });
    expect(
      await resolveArtifactSource(ref("0:0"), { fetchMessages: async () => [] }),
    ).toMatchObject({
      source: "live",
    });

    dispose();
    expect(
      await resolveArtifactSource(ref("0:0"), { fetchMessages: async () => [MULTI_ROW] }),
    ).toMatchObject({ source: "const a = 1;" });
  });
});
