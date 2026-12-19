/**
 * The fence ledger behind `partId` (P4a-0).
 *
 * The contract is determinism: a counter lives for ONE render pass, so a
 * second pass starts from zero again instead of continuing from wherever the
 * first pass ended. The React claim/read behavior is proven in the DOM suite
 * (`tests/dom/right-panel/artifact-identity.test.tsx`).
 */
import { describe, expect, it } from "bun:test";
import { createFenceCounter } from "@web/features/right-panel/state/artifactIdentity";

describe("createFenceCounter", () => {
  it("hands out ordinals in claim order starting at zero", () => {
    const counter = createFenceCounter();
    expect([counter.next(), counter.next(), counter.next()]).toEqual([0, 1, 2]);
  });

  it("restarts at zero for every render pass (a fresh object)", () => {
    const first = createFenceCounter();
    first.next();
    first.next();
    const second = createFenceCounter();
    expect(second.next()).toBe(0);
    // The finished pass is unaffected by the new one.
    expect(first.next()).toBe(2);
  });
});
