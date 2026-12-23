/**
 * Durable window identity: exclusive slot rules.
 *
 * Ownership is an exclusive lock (Web Locks in the browser, the native label in
 * Tauri), not a heartbeat. These tests drive the pure slot claim with a fake
 * lock table: two windows can never hold the same slot, a reload prefers its
 * session slot, a duplicated tab cannot keep a slot another window holds, and a
 * closed window's slot is reused on restart (that is what makes layouts
 * durable).
 */
import { describe, expect, it, afterEach } from "bun:test";
import {
  claimWindowSlot,
  ensureWindowIdentity,
  MAX_WINDOW_SLOTS,
  resetWindowIdentityForTests,
  resolveWindowIdentity,
} from "@web/lib/window-id";

function fakeLocks() {
  const held = new Set<string>();
  return {
    held,
    acquire: async (id: string): Promise<(() => void) | null> => {
      if (held.has(id)) return null;
      held.add(id);
      return () => {
        held.delete(id);
      };
    },
  };
}

describe("claimWindowSlot", () => {
  it("gives simultaneous windows distinct slots", async () => {
    const locks = fakeLocks();
    const first = await claimWindowSlot({ preferredId: null, acquire: locks.acquire });
    const second = await claimWindowSlot({ preferredId: null, acquire: locks.acquire });
    const third = await claimWindowSlot({ preferredId: null, acquire: locks.acquire });
    expect([first?.id, second?.id, third?.id]).toEqual(["window-1", "window-2", "window-3"]);
    expect(new Set(locks.held).size).toBe(3);
  });

  it("prefers the session slot on reload, and reuses a closed window's slot", async () => {
    const locks = fakeLocks();
    const first = await claimWindowSlot({ preferredId: null, acquire: locks.acquire });
    expect(first?.id).toBe("window-1");

    // Reload: the session slot is free again (the document's lock went away),
    // so the same record is restored even though other slots are free too.
    first!.release();
    const reload = await claimWindowSlot({ preferredId: "window-1", acquire: locks.acquire });
    expect(reload?.id).toBe("window-1");

    // A stale preferred slot (held by a live window) never steals it.
    const other = await claimWindowSlot({ preferredId: null, acquire: locks.acquire });
    expect(other?.id).toBe("window-2");
    const busyPreferred = await claimWindowSlot({
      preferredId: "window-2",
      acquire: locks.acquire,
    });
    expect(busyPreferred?.id).toBe("window-3");
  });

  it("a duplicated tab cannot keep a slot another window holds", async () => {
    const locks = fakeLocks();
    const original = await claimWindowSlot({ preferredId: null, acquire: locks.acquire });
    expect(original?.id).toBe("window-1");

    // The duplicate copies sessionStorage, so it also prefers window-1.
    const duplicate = await claimWindowSlot({ preferredId: "window-1", acquire: locks.acquire });
    expect(duplicate?.id).not.toBe("window-1");
    expect(duplicate?.id).toBe("window-2");
    expect(new Set([original?.id, duplicate?.id]).size).toBe(2);
  });

  it("returns null when every slot is held (caller falls back to a unique id)", async () => {
    const locks = fakeLocks();
    for (let index = 0; index < MAX_WINDOW_SLOTS; index++) {
      await claimWindowSlot({ preferredId: null, acquire: locks.acquire });
    }
    expect(locks.held.size).toBe(MAX_WINDOW_SLOTS);
    expect(await claimWindowSlot({ preferredId: null, acquire: locks.acquire })).toBeNull();
  });

  it("ignores a malformed preferred id", async () => {
    const locks = fakeLocks();
    const claimed = await claimWindowSlot({
      preferredId: "tauri-main",
      acquire: locks.acquire,
    });
    expect(claimed?.id).toBe("window-1");
  });
});

describe("resolveWindowIdentity - no identity without exclusive ownership", () => {
  const neverAcquires = async (): Promise<(() => void) | null> => null;

  it("all slots held + a preferred slot present => a unique id, not the preferred one", async () => {
    const first = await resolveWindowIdentity({
      nativeLabel: null,
      preferredId: "window-1",
      acquire: neverAcquires,
      maxSlots: 2,
    });
    const second = await resolveWindowIdentity({
      nativeLabel: null,
      preferredId: "window-1",
      acquire: neverAcquires,
      maxSlots: 2,
    });
    // The preferred slot was NOT acquired, so it must never be reused ...
    expect(first.id).not.toBe("window-1");
    expect(second.id).not.toBe("window-1");
    // ... and two windows without a slot still never share one record.
    expect(first.id).not.toBe(second.id);
    expect(first.release).toBeNull();
  });

  it("no Web Locks + duplicated sessionStorage => distinct ids", async () => {
    // An unavailable Web Locks API is exactly "acquire can never grant".
    const a = await resolveWindowIdentity({
      nativeLabel: null,
      preferredId: "window-2",
      acquire: neverAcquires,
    });
    const b = await resolveWindowIdentity({
      nativeLabel: null,
      preferredId: "window-2",
      acquire: neverAcquires,
    });
    expect([a.id, b.id]).not.toContain("window-2");
    expect(a.id).not.toBe(b.id);
  });

  it("the native label wins without touching the lock table", async () => {
    const resolved = await resolveWindowIdentity({
      nativeLabel: "tauri-main",
      preferredId: "window-1",
      acquire: async () => {
        throw new Error("must not acquire when a native label exists");
      },
    });
    expect(resolved).toEqual({ id: "tauri-main", release: null });
  });

  it("uses an exclusively acquired preferred slot when it is free", async () => {
    const held = new Set<string>();
    const acquire = async (id: string): Promise<(() => void) | null> => {
      if (held.has(id)) return null;
      held.add(id);
      return () => held.delete(id);
    };
    const resolved = await resolveWindowIdentity({
      nativeLabel: null,
      preferredId: "window-2",
      acquire,
    });
    expect(resolved.id).toBe("window-2");
    expect(held.has("window-2")).toBe(true);
  });
});

describe("ensureWindowIdentity concurrency", () => {
  afterEach(() => resetWindowIdentityForTests());

  it("two simultaneous calls share one claim (one session write)", async () => {
    const writes: string[] = [];
    const holder = globalThis as unknown as { sessionStorage?: unknown };
    const previous = holder.sessionStorage;
    holder.sessionStorage = {
      getItem: () => null,
      setItem: (key: string, value: string) => {
        if (key === "tbai:window-id") writes.push(value);
      },
      removeItem: () => {},
    };
    try {
      const [a, b] = await Promise.all([ensureWindowIdentity(), ensureWindowIdentity()]);
      expect(a).toBe(b);
      expect(writes.length).toBe(1);
    } finally {
      holder.sessionStorage = previous;
    }
  });
});
