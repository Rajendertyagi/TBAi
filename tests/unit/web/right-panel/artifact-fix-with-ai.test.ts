/**
 * The Artifact Fix with AI prompt (P4a-4): pure and scope-bound.
 *
 * The builder receives exactly the active artifact's reference and its latest
 * console error - there is no parameter through which another scope's data
 * could enter.
 */
import { describe, expect, it } from "bun:test";
import { buildArtifactFixPrompt } from "@web/features/right-panel/artifact/fixWithAi";

const REF = { conversationId: "conv-1", messageId: "msg-1", partId: "0:2" };

describe("buildArtifactFixPrompt", () => {
  it("carries the exact error and the full artifact reference", () => {
    const prompt = buildArtifactFixPrompt({
      ref: REF,
      error: "TypeError: boom is not a function",
    });
    expect(prompt).toContain("TypeError: boom is not a function");
    expect(prompt).toContain("conv-1 / msg-1 / 0:2");
    expect(prompt).toContain("Fix the artifact source");
  });

  it("is deterministic and embeds nothing but its inputs", () => {
    const first = buildArtifactFixPrompt({ ref: REF, error: "E1" });
    const second = buildArtifactFixPrompt({ ref: REF, error: "E1" });
    expect(first).toBe(second);
    // Another scope's ids appear only when they are passed in.
    expect(first).not.toContain("conv-2");
    expect(first).not.toContain("msg-2");
  });
});
