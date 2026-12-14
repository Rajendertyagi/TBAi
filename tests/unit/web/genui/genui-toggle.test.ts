/**
 * GenUI guidance toggle: per-conversation scope (item 4) and per-send
 * snapshot (item 8).
 */
import { afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  carriedToggleState,
  GENUI_DRAFT_KEY,
  genUiGuidanceFor,
  useGenUiToggleStore,
} from "@web/features/chat/state/genUiToggle.ts";
import { REPO_ROOT } from "../../../helpers/repo-root";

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

  it("the draft scope is one-shot: the first send snapshots it, then it is cleared", () => {
    useGenUiToggleStore.getState().toggle(null); // on for the draft
    // The send snapshot reads the draft scope...
    expect(genUiGuidanceFor(useGenUiToggleStore.getState().byConversation, null)).toBe(true);
    // ...and the composer clears it once a real conversation id exists.
    useGenUiToggleStore.getState().setEnabled(null, false);
    // The new conversation starts off, and the draft flag cannot reappear.
    expect(genUiGuidanceFor(useGenUiToggleStore.getState().byConversation, "conv_new")).toBe(false);
    expect(genUiGuidanceFor(useGenUiToggleStore.getState().byConversation, null)).toBe(false);
  });

  it("snapshots the flag per logical send (runtime reads sel.genui, not the live store)", () => {
    // Source guard: the request body must read the per-send snapshot, or a
    // continuation would flip when the user toggles mid-turn.
    const source = fs.readFileSync(path.join(REPO_ROOT, "web/src/runtime.ts"), "utf8");
    expect(source).toContain("genui: genUiGuidanceFor(");
    // Whitespace-tolerant: the formatter may re-wrap the expression.
    expect(source).toMatch(
      /\.\.\.\(\s*sel\.genui\s*\?\s*\{\s*genui:\s*true\s*\}\s*:\s*\{\s*\}\s*\)/,
    );
    // The body site must not read the store again.
    const bodySite = source.slice(source.indexOf("body: {"));
    expect(bodySite.slice(0, 1200)).not.toContain("useGenUiToggleStore.getState()");
  });
});

it("carries the draft choice to the first real conversation", () => {
  // Draft ON arrives with the first conversation id.
  expect(carriedToggleState({ [GENUI_DRAFT_KEY]: true }, "conv_a")).toEqual({ conv_a: true });
  // An explicit choice for that conversation is never overwritten.
  expect(carriedToggleState({ [GENUI_DRAFT_KEY]: true, conv_a: false }, "conv_a")).toEqual({
    conv_a: false,
  });
  // A draft OFF creates no entry (and is consumed).
  expect(carriedToggleState({ [GENUI_DRAFT_KEY]: false }, "conv_a")).toEqual({});
});
