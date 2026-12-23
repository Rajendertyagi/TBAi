/**
 * This window's durable identity.
 *
 * The identity scopes window-local layout records and is the concurrency token
 * on preference writes. It must be durable across an app restart and exclusive:
 * two windows may never share one record.
 *
 * Ownership comes from the platform, not from a heartbeat this code invents:
 *
 *  - **Tauri**: the native window label (`@tauri-apps/api/window`
 *    `getCurrentWindow().label`) - assigned by the window manager, stable across
 *    restarts, unique per window.
 *  - **Browser**: an exclusive Web Lock (`navigator.locks.request`) on a slot
 *    name. The lock is held for the window's lifetime and released by the
 *    browser when the document closes, so a restarted window can re-take its
 *    old slot and restore its layout, while a concurrently open window cannot.
 *    `sessionStorage` only remembers which slot this window had, so a reload
 *    prefers it.
 *  - **Fallback** (no Web Locks, no Tauri): a unique per-document id. Two
 *    windows still cannot share a record, but durability is impossible here -
 *    restoring a layout across a restart needs exclusive ownership of a stable
 *    name, and this environment offers neither - so no geometry is restored and
 *    nothing is persisted to pretend otherwise.
 *
 * Identity only - never a secret.
 */
import { isTauri } from "./platform";

/** Exclusive browser slots (multi-window layouts). */
export const MAX_WINDOW_SLOTS = 8;
const SESSION_KEY = "tbai:window-id";
const LOCK_PREFIX = "tbai-window-slot:";

/**
 * This window's identity. Empty until {@link ensureWindowIdentity} runs; the
 * application entry awaits it before mounting anything that persists.
 */
export let originWindowId = "";

function readSession(): string | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

function writeSession(id: string): void {
  try {
    sessionStorage?.setItem(SESSION_KEY, id);
  } catch {
    /* ignore */
  }
}

/**
 * Acquire an exclusive browser slot.
 *
 * Resolves a release function when the lock is free, or `null` when another
 * window holds it. The lock is held by keeping the request callback pending;
 * the browser releases it automatically when the document goes away.
 */
function acquireSlot(id: string): Promise<(() => void) | null> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (!locks) return Promise.resolve(null);
  return new Promise((resolve) => {
    let release: (() => void) | null = null;
    const hold = new Promise<void>((done) => {
      release = done;
    });
    void locks.request(`${LOCK_PREFIX}${id}`, { ifAvailable: true }, async (lock) => {
      if (!lock) {
        resolve(null);
        return;
      }
      resolve(() => release?.());
      await hold;
    });
  });
}

/**
 * Pick an exclusive slot. Pure over the injected `acquire` so the multi-window
 * rules are testable without a browser.
 *
 * The preferred (session) slot is tried first - a reload keeps its layout - then
 * every slot in order. Returns null when every slot is held by a live window.
 */
export async function claimWindowSlot(input: {
  preferredId: string | null;
  acquire: (id: string) => Promise<(() => void) | null>;
  maxSlots?: number;
}): Promise<{ id: string; release: () => void } | null> {
  const maxSlots = input.maxSlots ?? MAX_WINDOW_SLOTS;
  const order: string[] = [];
  const preferred =
    input.preferredId && /^window-\d+$/.test(input.preferredId) ? input.preferredId : null;
  if (preferred) order.push(preferred);
  for (let index = 1; index <= maxSlots; index++) {
    const id = `window-${index}`;
    if (!order.includes(id)) order.push(id);
  }
  for (const id of order) {
    const release = await input.acquire(id);
    if (release) return { id, release };
  }
  return null;
}

/** The native Tauri window label, namespaced and key-safe, or null outside Tauri. */
async function nativeWindowLabel(): Promise<string | null> {
  if (!isTauri()) return null;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const label = getCurrentWindow().label;
    if (!label) return null;
    return `tauri-${label.replace(/[^A-Za-z0-9_-]/g, "-")}`;
  } catch {
    return null;
  }
}

/** A collision-free identity for a window that could not get a slot. */
export function uniqueWindowId(): string {
  return `window-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Final identity resolution. Pure over its inputs so the exclusivity rule is
 * testable: the native label wins; otherwise an EXCLUSIVELY acquired slot;
 * otherwise a fresh unique id.
 *
 * The preferred (session) id is never reused here without the lock: it names a
 * slot another window may hold, and reusing it would give two windows one
 * layout record.
 */
export async function resolveWindowIdentity(input: {
  nativeLabel: string | null;
  preferredId: string | null;
  acquire: (id: string) => Promise<(() => void) | null>;
  maxSlots?: number;
  makeUniqueId?: () => string;
}): Promise<{ id: string; release: (() => void) | null }> {
  if (input.nativeLabel) return { id: input.nativeLabel, release: null };
  const claimed = await claimWindowSlot({
    preferredId: input.preferredId,
    acquire: input.acquire,
    ...(input.maxSlots === undefined ? {} : { maxSlots: input.maxSlots }),
  });
  if (claimed) return { id: claimed.id, release: claimed.release };
  return { id: (input.makeUniqueId ?? uniqueWindowId)(), release: null };
}

let releaseIdentity: (() => void) | null = null;
let identityClaim: Promise<string> | null = null;

/**
 * Claim this window's identity. Idempotent and concurrency-safe; the
 * application entry awaits it before mounting the app graph so every layout key
 * sees the final value. Concurrent callers share one claim.
 */
export function ensureWindowIdentity(): Promise<string> {
  if (originWindowId) return Promise.resolve(originWindowId);
  identityClaim ??= claimIdentity().finally(() => {
    identityClaim = null;
  });
  return identityClaim;
}

async function claimIdentity(): Promise<string> {
  const label = await nativeWindowLabel();
  const preferred = readSession();
  // A reload can briefly overlap the previous document's lock; retry the
  // preferred slot before giving up on it.
  const acquire = async (id: string): Promise<(() => void) | null> => {
    const attempts = id === preferred ? 20 : 1;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const release = await acquireSlot(id);
      if (release) return release;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return null;
  };
  const resolved = await resolveWindowIdentity({
    nativeLabel: label,
    preferredId: preferred,
    acquire,
  });
  releaseIdentity = resolved.release;
  originWindowId = resolved.id;
  writeSession(resolved.id);
  return originWindowId;
}

/** Release the exclusive hold (browser slots; a Tauri label needs no release). */
export function releaseWindowIdentity(): void {
  releaseIdentity?.();
  releaseIdentity = null;
}

/** Reset the module's identity state (tests only). */
export function resetWindowIdentityForTests(): void {
  releaseIdentity?.();
  releaseIdentity = null;
  identityClaim = null;
  originWindowId = "";
}

/**
 * Release the identity when the window closes. Returns the stop function.
 * (No heartbeat: ownership is the platform's lock or the native label.)
 */
export function startWindowLease(): () => void {
  if (typeof window === "undefined") return () => releaseWindowIdentity();
  const release = (): void => releaseWindowIdentity();
  window.addEventListener("pagehide", release);
  return () => {
    window.removeEventListener("pagehide", release);
    release();
  };
}
