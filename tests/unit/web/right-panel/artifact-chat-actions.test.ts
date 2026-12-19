/**
 * Pure contract of the chat fence artifact actions (P4a-4).
 *
 * The supported languages are the shared allowlist both renderers feed
 * (StreamdownCode for code kinds, the Mermaid renderer for mermaid); the ref
 * builder is the only place a fence becomes an `ArtifactRef`.
 */
import { describe, expect, it } from "bun:test";
import {
  fenceArtifactRef,
  isArtifactFenceLanguage,
} from "@web/features/right-panel/artifact/chatArtifactActions";

describe("isArtifactFenceLanguage", () => {
  it("accepts the artifact kinds and their aliases, case-insensitively", () => {
    for (const language of ["html", "htm", "HTML", "svg", "json", "markdown", "md", "mermaid"]) {
      expect(isArtifactFenceLanguage(language)).toBe(true);
    }
  });

  it("rejects languages with no artifact renderer", () => {
    for (const language of ["", "ts", "diff", "spec", "bash"]) {
      expect(isArtifactFenceLanguage(language)).toBe(false);
    }
  });
});

describe("fenceArtifactRef", () => {
  it("builds the ref from the conversation and the claimed fence identity", () => {
    expect(fenceArtifactRef("conv-1", { messageId: "msg-1", partId: "2:3" })).toEqual({
      conversationId: "conv-1",
      messageId: "msg-1",
      partId: "2:3",
    });
  });

  it("is null without either half (draft chat, fence outside the provider)", () => {
    expect(fenceArtifactRef(null, { messageId: "msg-1", partId: "0:0" })).toBeNull();
    expect(fenceArtifactRef("conv-1", null)).toBeNull();
  });
});
