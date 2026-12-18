/**
 * Action-row folding: priority order decides what stays, the overflow
 * trigger's own width is reserved before the split, and an unmeasured row
 * (width 0 on first paint) keeps everything visible rather than guessing.
 */
import { describe, expect, it } from "bun:test";
import { foldActions } from "@web/features/right-panel/browser/overflow";

const ACTIONS = [
  { id: "send", width: 28 },
  { id: "fix", width: 28 },
  { id: "copy-url", width: 28 },
  { id: "copy-html", width: 28 },
  { id: "external", width: 28 },
];

function ids(actions: readonly { id: string }[]): string[] {
  return actions.map((action) => action.id);
}

describe("foldActions", () => {
  it("keeps everything when it fits", () => {
    const result = foldActions(ACTIONS, 200, 28);
    expect(ids(result.visible)).toEqual(["send", "fix", "copy-url", "copy-html", "external"]);
    expect(result.hidden).toEqual([]);
  });

  it("folds trailing actions in priority order", () => {
    // 100px, overflow reserved 28 -> 72px budget -> two 28px actions fit.
    const result = foldActions(ACTIONS, 100, 28);
    expect(ids(result.visible)).toEqual(["send", "fix"]);
    expect(ids(result.hidden)).toEqual(["copy-url", "copy-html", "external"]);
  });

  it("reserves the overflow trigger even when the budget is tight", () => {
    // 80px fits two actions (56) but not the trigger too: only one stays.
    const result = foldActions(ACTIONS, 80, 28);
    expect(ids(result.visible)).toEqual(["send"]);
    expect(ids(result.hidden)).toEqual(["fix", "copy-url", "copy-html", "external"]);
  });

  it("hides everything into overflow when not even one fits", () => {
    const result = foldActions(ACTIONS, 40, 28);
    expect(result.visible).toEqual([]);
    expect(ids(result.hidden)).toEqual(["send", "fix", "copy-url", "copy-html", "external"]);
  });

  it("keeps an unmeasured row fully visible", () => {
    const result = foldActions(ACTIONS, 0, 28);
    expect(ids(result.visible)).toEqual(["send", "fix", "copy-url", "copy-html", "external"]);
    expect(result.hidden).toEqual([]);
  });

  it("is generic over the action payload", () => {
    const result = foldActions([{ id: "a", width: 10, label: "A" }], 5, 28);
    expect(result.hidden[0]?.label).toBe("A");
  });
});
