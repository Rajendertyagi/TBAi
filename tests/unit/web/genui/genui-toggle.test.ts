/**
 * GenUI guidance toggle: per-conversation scope (item 4).
 */
import { afterEach, describe, expect, it } from "bun:test";
import {
  GENUI_DRAFT_KEY,
  genUiGuidanceFor,
  useGenUiToggleStore,
} from "@web/features/chat/state/genUiToggle.ts";

afterEach(() => {
  useGenUiToggleStore.setState({ byConversation: {} });
});

describe("GenUI guidance scope", () => {
  it("is per conversation: A stays on while B is off", () => {
    useGenUiToggleStore.getState().toggle("conv_a");
    const on = () => useGenUiToggleStore.getState().byConversation;
    expect(genUiGuidanceFor(on(), "conv_a")).toBe(true);
    // Sending in B does not inherit A's guidance.
    expect(genUiGuidanceFor(on(), "conv_b")).toBe(false);

    useGenUiToggleStore.getState().toggle("conv_b");
    expect(genUiGuidanceFor(on(), "conv_b")).toBe(true);
    // Back in A it is still on.
    expect(genUiGuidanceFor(on(), "conv_a")).toBe(true);

    useGenUiToggleStore.getState().toggle("conv_a");
    expect(genUiGuidanceFor(on(), "conv_a")).toBe(false);
    expect(genUiGuidanceFor(on(), "conv_b")).toBe(true);
  });

  it("uses a draft key before the first send", () => {
    useGenUiToggleStore.getState().toggle(null);
    const map = useGenUiToggleStore.getState().byConversation;
    expect(genUiGuidanceFor(map, null)).toBe(true);
    expect(genUiGuidanceFor(map, undefined)).toBe(true);
    // The draft flag does not leak into a real conversation.
    expect(genUiGuidanceFor(map, "conv_a")).toBe(false);
    expect(Object.keys(map)).toEqual([GENUI_DRAFT_KEY]);
  });
});
