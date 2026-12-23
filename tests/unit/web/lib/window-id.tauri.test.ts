/**
 * Tauri window identity: the native label is the durable identity.
 *
 * The browser path (Web Locks) is covered by `window-id.test.ts` and the
 * `window-identity` e2e. This file proves the desktop path without a desktop:
 * the dynamic `@tauri-apps/api/window` import is mocked, `isTauri()` is made
 * true, and a lock table that THROWS if touched proves no lock is ever
 * requested. A stale session slot must not change the answer - the label is
 * stable across reloads/restarts by itself.
 *
 * Kept in its own file: `mock.module` is process-wide for the file, so it can
 * never leak into the pure slot tests.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";

mock.module("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: "Main Window: 1" }),
}));

const { ensureWindowIdentity, resetWindowIdentityForTests } = await import("@web/lib/window-id");

let savedWindow: PropertyDescriptor | undefined;
let savedNavigator: PropertyDescriptor | undefined;
let savedSession: PropertyDescriptor | undefined;
let lockRequests = 0;

function install(name: "window" | "navigator" | "sessionStorage", value: unknown): void {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  if (name === "window") savedWindow = descriptor;
  if (name === "navigator") savedNavigator = descriptor;
  if (name === "sessionStorage") savedSession = descriptor;
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

beforeEach(() => {
  resetWindowIdentityForTests();
  lockRequests = 0;
  // isTauri() is a presence check on this marker.
  install("window", { __TAURI_INTERNALS__: {} });
  // Any lock request is a defect on the native-label path.
  install("navigator", {
    locks: {
      request: () => {
        lockRequests += 1;
        throw new Error("the lock table must not be touched in Tauri");
      },
    },
  });
  // A stale session slot from a previous browser-mode session.
  install("sessionStorage", {
    getItem: () => "window-7",
    setItem: () => {},
    removeItem: () => {},
  });
});

afterEach(() => {
  resetWindowIdentityForTests();
  const restore = (name: string, descriptor: PropertyDescriptor | undefined) => {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete (globalThis as Record<string, unknown>)[name];
  };
  restore("window", savedWindow);
  restore("navigator", savedNavigator);
  restore("sessionStorage", savedSession);
  savedWindow = undefined;
  savedNavigator = undefined;
  savedSession = undefined;
});

describe("Tauri window identity", () => {
  it("uses the namespaced native label, sanitized, and touches no lock", async () => {
    const id = await ensureWindowIdentity();
    expect(id.startsWith("tauri-")).toBe(true);
    expect(id).toContain("Main-Window");
    // Only key-safe characters survive (the id is a layout-key segment).
    expect(id).not.toMatch(/[^A-Za-z0-9_-]/);
    expect(id).not.toContain(" ");
    expect(lockRequests).toBe(0);
  });

  it("keeps the same id on reload, ignoring a stale session slot", async () => {
    const first = await ensureWindowIdentity();
    // A reload starts the module fresh but keeps sessionStorage (here: a slot
    // from an old browser-mode session). The native label still wins.
    resetWindowIdentityForTests();
    const second = await ensureWindowIdentity();
    expect(second).toBe(first);
    expect(second).not.toBe("window-7");
    expect(lockRequests).toBe(0);
  });
});
