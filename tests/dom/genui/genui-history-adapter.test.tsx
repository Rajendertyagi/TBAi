/**
 * Adapter-level history round trip for a GenUI spec fence.
 *
 * Drives the REAL `createThreadHistoryAdapter().withFormat(...)` append path
 * with a fake host, a fake format adapter and a stubbed fetch, then decodes the
 * persisted storage JSON with the same `formatAdapter.decode` the adapter hands
 * its window controller (no MarkdownText render here - the reload-identity DOM
 * case covers render equality). The windowed LOAD path is not exercised: it is
 * owned by the WindowController (runtime-bound).
 */
import { describe, expect, it } from "bun:test";
import { createThreadHistoryAdapter } from "@web/adapters/threadHistoryAdapter.ts";

const FENCE_TEXT = [
  "Here is the generated UI:",
  "",
  "```spec",
  '{"op":"add","path":"/root","value":"main"}',
  '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{"title":"Persisted card"},"children":["text"]}}',
  '{"op":"add","path":"/elements/text","value":{"type":"Text","props":{"text":"persisted body"},"children":[]}}',
  "```",
].join("\n");

interface StoredRow {
  id: string;
  parent_id: string | null;
  format: string;
  content: unknown;
}

describe("history adapter round trip", () => {
  it("persists the spec fence intact through the real withFormat append", async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      return new Response(JSON.stringify({ messages: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
    try {
      const adapter = createThreadHistoryAdapter(() => ({
        threadListItem: {
          getState: () => ({ remoteId: "conv-test" }),
          initialize: async () => ({ remoteId: "conv-test" }),
        },
      }));
      // Mirrors the runtime's storageFormatAdapter contract.
      const formatAdapter = {
        format: "test/v1",
        getId: (message: { id: string }) => message.id,
        encode: (item: unknown) => JSON.stringify(item),
        decode: (stored: unknown) => JSON.parse(String(stored)),
      };
      const message = {
        id: "assistant-1",
        role: "assistant",
        parts: [{ type: "text", text: FENCE_TEXT }],
      };

      await adapter.withFormat?.(formatAdapter as never).append?.({ parentId: null, message });

      expect(calls).toHaveLength(1);
      expect(calls[0]?.url).toBe("/api/conversations/conv-test/messages");
      expect(calls[0]?.method).toBe("POST");
      const body = JSON.parse(calls[0]?.body ?? "{}") as { message: StoredRow };
      // The storage shape is exactly { id, parent_id, format, content }.
      expect(body.message.id).toBe("assistant-1");
      expect(body.message.parent_id).toBeNull();
      expect(body.message.format).toBe("test/v1");

      // The persisted content decodes back to the SAME fence text.
      const decoded = formatAdapter.decode(body.message.content) as {
        message: { parts: Array<{ text: string }> };
      };
      const decodedText = decoded.message.parts.map((part) => part.text).join("");
      expect(decodedText).toBe(FENCE_TEXT);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }, 60000);
});
