/** The settle gate decision: discriminating by construction. */
import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { shouldRunSettlePass } from "@web/features/genui/settleDecision.ts";
import { REPO_ROOT } from "../../../helpers/repo-root";

const base = { throttledSource: "B", source: "B", isIncomplete: false, lastSettledSource: null };

describe("shouldRunSettlePass", () => {
  it("refuses while the throttle is behind the source (the bug case)", () => {
    // The rendered spec is A while the fence already is B: validating now
    // would warn about A and record B as settled.
    expect(shouldRunSettlePass({ ...base, throttledSource: "A" })).toBe(false);
  });

  it("runs when caught up and complete", () => {
    expect(shouldRunSettlePass(base)).toBe(true);
  });

  it("refuses while the fence is incomplete", () => {
    expect(shouldRunSettlePass({ ...base, isIncomplete: true })).toBe(false);
  });

  it("refuses a source that was already settled", () => {
    expect(shouldRunSettlePass({ ...base, lastSettledSource: "B" })).toBe(false);
  });

  it("runs for a new source after an older settle", () => {
    expect(shouldRunSettlePass({ ...base, lastSettledSource: "A" })).toBe(true);
  });

  it("is the ONLY gate the settle effect applies (no inline comparison)", () => {
    const source = fs.readFileSync(
      path.join(REPO_ROOT, "web/src/features/genui/GenUIFence.tsx"),
      "utf8",
    );
    expect(source).toContain("shouldRunSettlePass({");
    expect(source).not.toContain("throttledCode !== code");
  });
});
