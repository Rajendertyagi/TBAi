/**
 * This window's durable identity, and the housekeeping of the layout records
 * that are keyed by it.
 *
 * `sessionStorage` alone is not durable: closing the app loses it, so every
 * restart minted a new id and left the previous window's layout records
 * orphaned forever. The id is therefore a SLOT in a small localStorage
 * registry (`tbai:window-slots:v1`) with a heartbeat lease:
 *
 *   - a reload keeps the slot through `sessionStorage` (same window);
 *   - a restarted app re-claims its stale slot, so its layouts restore;
 *   - a second live window keeps its own slot (a fresh window never steals a
 *     slot whose lease is still alive);
 *   - a duplicated tab (sessionStorage is copied) notices that the registry
 *     token is no longer its own and claims a different slot.
 *
 * Slots are bounded (`MAX_WINDOW_SLOTS`), so layout records can never grow with
 * the number of restarts; `pruneStaleLayoutRecords` additionally removes
 * records of windows that are gone and caps each window's context records.
 *
 * Identity only - never a secret. It is sent as an opaque concurrency token on
 * preference writes and is the scope segment of window-local layout keys.
 * Layout-record housekeeping lives with the records (`layoutPersistence`): a
 * generic lib module must not depend on a feature.
 */

const SESSION_KEY = "tbai:window-id";
const SESSION_TOKEN_KEY = "tbai:window-token";
const REGISTRY_KEY = "tbai:window-slots:v1";

/** How long a slot without a heartbeat is considered abandoned. */
export const WINDOW_LEASE_MS = 30_000;
/** Heartbeat period; well inside the lease. */
export const WINDOW_HEARTBEAT_MS = 5_000;
/** Durable window slots (multi-window layouts). */
export const MAX_WINDOW_SLOTS = 8;

/** One claimed window slot. `heartbeat` 0 means released. */
export interface WindowSlot {
  heartbeat: number;
  token: string;
}

export type WindowSlots = Record<string, WindowSlot>;

function newToken(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `t-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

/** Defensive read: a corrupt registry is an empty one, never a throw. */
export function parseWindowSlots(raw: string | null): WindowSlots {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) return {};
    const slots: WindowSlots = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== "object" || value === null) continue;
      const entry = value as Record<string, unknown>;
      const heartbeat = typeof entry.heartbeat === "number" ? entry.heartbeat : 0;
      const token = typeof entry.token === "string" ? entry.token : "";
      slots[id] = { heartbeat, token };
    }
    return slots;
  } catch {
    return {};
  }
}

/**
 * Slot this window should use. Pure over the registry so the multi-window
 * rules are testable without a browser.
 *
 * Reuses the session slot when its registry token still matches (a reload), or
 * takes the first abandoned slot, or a fresh id when every slot is alive.
 */
export function claimWindowSlot(input: {
  sessionId: string | null;
  sessionToken: string | null;
  slots: WindowSlots;
  now: number;
  maxSlots?: number;
}): { id: string; reused: boolean } {
  const { sessionId, sessionToken, slots, now } = input;
  const maxSlots = input.maxSlots ?? MAX_WINDOW_SLOTS;
  if (sessionId) {
    const entry = slots[sessionId];
    // Same token = same window reloading; a different token means a duplicated
    // tab copied our sessionStorage and the other window already owns it.
    if (entry && entry.token === sessionToken) return { id: sessionId, reused: true };
    if (!entry) return { id: sessionId, reused: false };
  }
  for (let index = 0; index < maxSlots; index++) {
    const id = `window-${index + 1}`;
    const entry = slots[id];
    if (!entry || now - entry.heartbeat > WINDOW_LEASE_MS) return { id, reused: Boolean(entry) };
  }
  // Every slot is alive: never steal one (that would make two windows write
  // the same layout records). A fresh id simply starts without a saved layout.
  return {
    id: `window-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    reused: false,
  };
}

/** Slot ids whose lease is still alive (plus `extra`, usually the current one). */
export function liveWindowIds(slots: WindowSlots, now: number, extra?: string): string[] {
  const ids = Object.entries(slots)
    .filter(([, slot]) => now - slot.heartbeat <= WINDOW_LEASE_MS)
    .map(([id]) => id);
  if (extra && !ids.includes(extra)) ids.push(extra);
  return ids;
}

// ── Browser wiring ─────────────────────────────────────────────────────────

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readRegistry(storage: Storage | null = defaultStorage()): WindowSlots {
  try {
    return parseWindowSlots(storage?.getItem(REGISTRY_KEY) ?? null);
  } catch {
    return {};
  }
}

/** Current slot registry (defensive read; exported for layout housekeeping). */
export function readWindowSlots(): WindowSlots {
  return readRegistry();
}

function writeRegistry(slots: WindowSlots, storage: Storage | null = defaultStorage()): void {
  try {
    storage?.setItem(REGISTRY_KEY, JSON.stringify(slots));
  } catch {
    /* storage full/blocked - identity falls back to the session value */
  }
}

function readSession(key: string): string | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSession(key: string, value: string): void {
  try {
    sessionStorage?.setItem(key, value);
  } catch {
    /* ignore */
  }
}

/** Claim (or keep) this window's slot, retrying when another window races us. */
function claimWindowIdentity(): { id: string; token: string } {
  const sessionId = readSession(SESSION_KEY);
  const sessionToken = readSession(SESSION_TOKEN_KEY);
  for (let attempt = 0; attempt < MAX_WINDOW_SLOTS; attempt++) {
    const slots = readRegistry();
    const { id } = claimWindowSlot({
      sessionId: attempt === 0 ? sessionId : null,
      sessionToken: attempt === 0 ? sessionToken : null,
      slots,
      now: Date.now(),
    });
    const token =
      id === sessionId && sessionToken && slots[id]?.token === sessionToken
        ? sessionToken
        : newToken();
    writeRegistry({ ...slots, [id]: { heartbeat: Date.now(), token } });
    // Read back: another window may have written the same slot between our
    // read and write. Last writer wins; the loser retries with a fresh claim.
    if (readRegistry()[id]?.token === token) {
      writeSession(SESSION_KEY, id);
      writeSession(SESSION_TOKEN_KEY, token);
      return { id, token };
    }
  }
  const id = `window-${Math.random().toString(36).slice(2)}`;
  const token = newToken();
  writeSession(SESSION_KEY, id);
  writeSession(SESSION_TOKEN_KEY, token);
  return { id, token };
}

const claim = claimWindowIdentity();

/** This window's durable identity (a registry slot whenever one is available). */
export const originWindowId = claim.id;
/** Token proving this window still owns its slot. */
export const originWindowToken = claim.token;

/**
 * Keep this window's lease fresh and release it on close. Returns the stop
 * function (heartbeat cleared, slot released for the next start to reuse).
 */
export function startWindowLease(): () => void {
  const refresh = (): void => {
    const slots = readRegistry();
    const entry = slots[originWindowId];
    if (!entry || entry.token !== originWindowToken) return;
    writeRegistry({ ...slots, [originWindowId]: { ...entry, heartbeat: Date.now() } });
  };
  const timer = setInterval(refresh, WINDOW_HEARTBEAT_MS);
  refresh();
  let stopped = false;
  const release = (): void => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    const slots = readRegistry();
    if (slots[originWindowId]?.token !== originWindowToken) return;
    writeRegistry({ ...slots, [originWindowId]: { heartbeat: 0, token: originWindowToken } });
  };
  if (typeof window !== "undefined") window.addEventListener("pagehide", release);
  return () => {
    if (typeof window !== "undefined") window.removeEventListener("pagehide", release);
    release();
  };
}
