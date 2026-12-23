/**
 * Durable window identity: slot registry rules.
 *
 * These are the multi-window semantics the layout records depend on - a
 * reload keeps its slot, a duplicated tab does not, a restarted app reclaims
 * its stale slot, and a live window is never stolen from.
 */
import { describe, expect, it } from "bun:test";
import {
  claimWindowSlot,
  liveWindowIds,
  MAX_WINDOW_SLOTS,
  parseWindowSlots,
  WINDOW_LEASE_MS,
  type WindowSlots,
} from "@web/lib/window-id";

const NOW = 1_000_000;
const LIVE = { heartbeat: NOW - 1_000, token: "live-token" };
const STALE = { heartbeat: NOW - WINDOW_LEASE_MS - 1, token: "stale-token" };

describe("window slot registry", () => {
  it("reads a corrupt registry as empty", () => {
    expect(parseWindowSlots("{not json")).toEqual({});
    expect(parseWindowSlots(null)).toEqual({});
    expect(parseWindowSlots(JSON.stringify({ "window-1": { heartbeat: 5, token: "t" } }))).toEqual({
      "window-1": { heartbeat: 5, token: "t" },
    });
  });

  it("keeps the session slot on reload when its token still matches", () => {
    const slots: WindowSlots = { "window-2": { heartbeat: NOW, token: "mine" } };
    expect(
      claimWindowSlot({ sessionId: "window-2", sessionToken: "mine", slots, now: NOW }),
    ).toEqual({ id: "window-2", reused: true });
  });

  it("does not keep a session slot another window stole (duplicated tab)", () => {
    const slots: WindowSlots = {
      "window-1": { heartbeat: NOW, token: "other" },
      "window-2": { heartbeat: NOW, token: "busy" },
    };
    // Same session id, different token: the other window owns window-1 now.
    const claimed = claimWindowSlot({
      sessionId: "window-1",
      sessionToken: "copied",
      slots,
      now: NOW,
    });
    expect(claimed.id).not.toBe("window-1");
  });

  it("reclaims an abandoned slot after the lease, so a restart restores its layout", () => {
    const slots: WindowSlots = { "window-1": STALE, "window-2": LIVE };
    expect(claimWindowSlot({ sessionId: null, sessionToken: null, slots, now: NOW })).toEqual({
      id: "window-1",
      reused: true,
    });
  });

  it("never steals a live slot; a fresh id is used when all slots are alive", () => {
    const slots: WindowSlots = {};
    for (let index = 0; index < MAX_WINDOW_SLOTS; index++) {
      slots[`window-${index + 1}`] = LIVE;
    }
    const claimed = claimWindowSlot({ sessionId: null, sessionToken: null, slots, now: NOW });
    expect(claimed.reused).toBe(false);
    expect(slots[claimed.id]).toBeUndefined();
  });

  it("lists only live slots, plus the current id", () => {
    const slots: WindowSlots = { "window-1": STALE, "window-2": LIVE };
    expect(liveWindowIds(slots, NOW)).toEqual(["window-2"]);
    expect(liveWindowIds(slots, NOW, "window-1")).toEqual(["window-2", "window-1"]);
  });
});
