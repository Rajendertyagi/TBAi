/** Host identity: stable per host object, distinct between hosts. */
import { describe, expect, it } from "bun:test";
import { hostIdFor } from "@web/features/genui/hostIdentity.ts";

describe("hostIdFor", () => {
  it("is stable for one host (a remount keeps it)", () => {
    const host = {};
    expect(hostIdFor(host)).toBe(hostIdFor(host));
  });

  it("differs between hosts", () => {
    expect(hostIdFor({})).not.toBe(hostIdFor({}));
  });
});
