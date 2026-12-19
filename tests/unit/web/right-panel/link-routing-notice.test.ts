/**
 * The one-time link-routing notice (P4a-4).
 *
 * Pure: an injected storage and notifier stand in for localStorage and sonner,
 * so the "exactly once, even when dismissed" contract is executable without a
 * DOM.
 */
import { describe, expect, it } from "bun:test";
import {
  LINK_ROUTING_NOTICE_KEY,
  maybeShowLinkRoutingNotice,
  type LinkRoutingNoticeStorage,
} from "@web/features/right-panel/state/linkRoutingNotice";

function memoryStorage(initial: Record<string, string> = {}): LinkRoutingNoticeStorage & {
  values: Record<string, string>;
} {
  const values = { ...initial };
  return {
    values,
    getItem: (key) => values[key] ?? null,
    setItem: (key, value) => {
      values[key] = value;
    },
  };
}

describe("maybeShowLinkRoutingNotice", () => {
  it("shows once and remembers it, even though the toast is dismissible", () => {
    const storage = memoryStorage();
    const shown: Array<[string, string]> = [];
    const notify = (title: string, description: string) => shown.push([title, description]);

    expect(maybeShowLinkRoutingNotice({ storage, notify })).toBe(true);
    expect(shown).toHaveLength(1);
    expect(storage.values[LINK_ROUTING_NOTICE_KEY]).toBe("1");

    // Dismissing the toast changes nothing in storage: the second open is silent.
    expect(maybeShowLinkRoutingNotice({ storage, notify })).toBe(false);
    expect(shown).toHaveLength(1);
  });

  it("stays silent when the flag was already persisted", () => {
    const storage = memoryStorage({ [LINK_ROUTING_NOTICE_KEY]: "1" });
    let calls = 0;
    expect(
      maybeShowLinkRoutingNotice({
        storage,
        notify: () => {
          calls += 1;
        },
      }),
    ).toBe(false);
    expect(calls).toBe(0);
  });

  it("marks the flag before notifying, so a failed toast cannot repeat", () => {
    const storage = memoryStorage();
    expect(() =>
      maybeShowLinkRoutingNotice({
        storage,
        notify: () => {
          throw new Error("toast host gone");
        },
      }),
    ).toThrow();
    expect(storage.values[LINK_ROUTING_NOTICE_KEY]).toBe("1");
    // The next call is silent because the flag is already written.
    let calls = 0;
    expect(
      maybeShowLinkRoutingNotice({
        storage,
        notify: () => {
          calls += 1;
        },
      }),
    ).toBe(false);
    expect(calls).toBe(0);
  });

  it("skips (rather than nags) when storage is absent or throws", () => {
    let calls = 0;
    const notify = () => {
      calls += 1;
    };
    expect(maybeShowLinkRoutingNotice({ storage: null, notify })).toBe(false);
    const throwing: LinkRoutingNoticeStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {},
    };
    expect(maybeShowLinkRoutingNotice({ storage: throwing, notify })).toBe(false);
    expect(calls).toBe(0);
  });
});
