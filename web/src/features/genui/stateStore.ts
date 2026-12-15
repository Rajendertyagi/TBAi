/**
 * Per-block GenUI state.
 *
 * Owner: `web/src/features/genui/`. Each fence block gets its own
 * `createStateStore` instance, kept in a bounded in-memory LRU so a
 * virtualized remount restores form state. Seeding is NOT one-shot: `/state/*`
 * patches usually arrive after `/root`, so every spec change merges only newly
 * arrived pointers the user has not edited (`seededPaths` + `editedPaths`).
 *
 * This is UI state only - never persisted conversation content.
 */

import { createStateStore, type StateStore } from "@json-render/core";
import { flattenToPointers } from "@json-render/core/store-utils";

/**
 * The per-block state key: host, conversation, message and fence identity.
 *
 * Every part is needed: a fence identity repeats across messages, message ids
 * repeat across hosts showing the same conversation, and form state must never
 * cross any of those boundaries.
 */
export function blockStateKey(
  hostId: string,
  conversationId: string,
  messageId: string,
  identity: string,
): string {
  return `${hostId}:${conversationId}:${messageId}:${identity}`;
}

export interface GenUIStateEntry {
  readonly store: StateStore;
  /** Paths written from the spec's own defaults. */
  readonly seededPaths: Set<string>;
  /** Paths the user (or an action) changed away from the seeded value. */
  readonly editedPaths: Set<string>;
  /**
   * Whether this block's response was already sent.
   *
   * Kept on the entry, not the component: Streamdown can remount a fence when
   * it completes, and a remount must not allow a second submission. Reset
   * State drops the entry, so an explicit reset allows a fresh submit.
   */
  submitted: boolean;
  /**
   * Whether the submission is CONFIRMED (the reply completed), as opposed to
   * merely appended. The receipt text waits for this; the control lock does
   * not. Set only by the fence's outcome effect, cleared with the entry.
   */
  confirmed: boolean;
  /**
   * The send whose transport outcome is still unknown, persisted beside
   * `submitted` so a virtualized row that unmounts mid-turn can still
   * attribute a failure (and allow exactly one retry) after it remounts.
   */
  pendingOutcome: {
    userMessageId: string | null;
    messageCountAtSend: number;
    /** When it was recorded - the TTL in `sweep` reads it. */
    at: number;
  } | null;
  /** What the "Submitted" receipt shows; cleared by Reset State. */
  submittedSummary: string | null;
}

export interface GenUIStateCache {
  /** The entry for a block, creating (and evicting) if needed. Touches the LRU. */
  ensure(key: string, initialState?: Record<string, unknown>): GenUIStateEntry;
  /** Read without creating. Touches the LRU. */
  get(key: string): GenUIStateEntry | undefined;
  /**
   * Read without creating OR touching: safe during React render, where an
   * aborted/concurrent render must not reorder the LRU.
   */
  peek(key: string): GenUIStateEntry | undefined;
  /**
   * The entry, created if absent but WITHOUT eviction: the render-safe insert.
   * Pair with {@link sweep} from an effect so eviction never runs in render.
   */
  create(key: string, initialState?: Record<string, unknown>): GenUIStateEntry;
  /**
   * Inserts an entry already created by a render (the per-mount local store),
   * or returns the one that is cached. Pairs with the commit effect.
   */
  adopt(key: string, entry: GenUIStateEntry): GenUIStateEntry;
  /** Mount-scoped protection: a held key is never swept. Refcounted. */
  hold(key: string): void;
  /** Ends one hold; the key becomes evictable again at zero. */
  release(key: string): void;
  /** Evicts down to capacity, never a held key. Call from an effect, never render. */
  sweep(): void;
  /** Merge the spec's state defaults into the block store. */
  seed(key: string, specState: Record<string, unknown> | undefined): void;
  /** Drop one block (message removed, or Reset State). */
  clear(key: string): void;
  /** Drop every block belonging to one message IN THIS HOST (the message was removed). */
  clearMessage(hostId: string, messageId: string): void;
  clearAll(): void;
  readonly size: number;
  readonly keys: readonly string[];
}

/**
 * Last value the cache knows for a path, per entry: a difference means an edit.
 * Module-level because an entry may be built by a render (local store) and
 * adopted into the cache later - it must carry its tracking with it.
 */
const knownValuesByEntry = new WeakMap<GenUIStateEntry, Map<string, unknown>>();

/**
 * Builds one standalone entry (store + tracking). Not inserted anywhere; the
 * per-mount local store uses it during render, and `adopt` makes it cached.
 *
 * @param initialState Values the store starts with.
 * @returns The entry.
 */
export function createGenUIStateEntry(initialState?: Record<string, unknown>): GenUIStateEntry {
  const store = createStateStore(initialState ?? {});
  const entry: GenUIStateEntry = {
    store,
    seededPaths: new Set<string>(),
    editedPaths: new Set<string>(),
    submitted: false,
    confirmed: false,
    pendingOutcome: null,
    submittedSummary: null,
  };
  const known = new Map<string, unknown>(
    Object.entries(flattenToPointers(store.getSnapshot() as Record<string, unknown>)),
  );
  knownValuesByEntry.set(entry, known);
  store.subscribe(() => {
    const current = flattenToPointers(store.getSnapshot() as Record<string, unknown>);
    for (const [path, value] of Object.entries(current)) {
      // A path that did not exist before and was not seeded is a user
      // creation: it must be protected too, or a later /state patch would
      // overwrite it. Seeded writes record their value in `known` BEFORE the
      // store update, so they never look like edits.
      if (!known.has(path) || known.get(path) !== value) entry.editedPaths.add(path);
      known.set(path, value);
    }
  });
  return entry;
}

/**
 * Creates the bounded per-block state cache.
 *
 * @param capacity Maximum live stores; the least recently used is evicted.
 * @returns The cache.
 */
export function createGenUIStateCache(capacity: number): GenUIStateCache {
  const entries = new Map<string, GenUIStateEntry>();
  /** Mount holds per key: a held block is never swept. */
  const holds = new Map<string, number>();

  function touch(key: string, entry: GenUIStateEntry): GenUIStateEntry {
    entries.delete(key);
    entries.set(key, entry);
    return entry;
  }

  function ensure(key: string, initialState?: Record<string, unknown>): GenUIStateEntry {
    const existing = entries.get(key);
    if (existing) return touch(key, existing);
    const entry = createGenUIStateEntry(initialState);
    entries.set(key, entry);
    return entry;
  }

  /**
   * Entries with an unresolved send outcome stay resident (their row may be
   * unmounted), but not forever: at most `PENDING_PROTECTION_CAP` of the
   * newest are protected, and only for `PENDING_TTL_MS`. The fence clears the
   * record when the outcome is attributed or on reset; the cap and TTL are the
   * backstop for a turn that never settles.
   */
  const PENDING_PROTECTION_CAP = 8;
  const PENDING_TTL_MS = 10 * 60_000;
  function protectedPending(now: number): Set<string> {
    const live = [...entries.entries()]
      .flatMap(([key, entry]) => {
        const pending = entry.pendingOutcome;
        return pending !== null && now - pending.at < PENDING_TTL_MS
          ? [{ key, at: pending.at }]
          : [];
      })
      // By PENDING time, not Map order: recording a new pending on an old
      // entry does not promote it in the Map, so insertion order would drop
      // the newest record from protection.
      .sort((left, right) => left.at - right.at)
      .map((pending) => pending.key);
    return new Set(live.slice(-PENDING_PROTECTION_CAP));
  }

  function sweep(): void {
    while (entries.size > capacity) {
      // Protection wins over the cap: evict the oldest block that is neither
      // held nor pending-protected; if every block is protected, keep them all.
      const protectPending = protectedPending(Date.now());
      const victim = [...entries.keys()].find((key) => !holds.has(key) && !protectPending.has(key));
      if (victim === undefined) return;
      entries.delete(victim);
    }
  }

  return {
    ensure(key, initialState) {
      const entry = ensure(key, initialState);
      sweep();
      return entry;
    },
    get: (key) => {
      const entry = entries.get(key);
      return entry === undefined ? undefined : touch(key, entry);
    },
    peek: (key) => entries.get(key),
    create(key, initialState) {
      const existing = entries.get(key);
      return existing ?? ensure(key, initialState);
    },
    adopt(key, entry) {
      const existing = entries.get(key);
      // Adopting an existing entry PROMOTES it: a remounted block is in use
      // now, and must not be evicted right after its unmount for being old.
      if (existing) return touch(key, existing);
      entries.set(key, entry);
      return entry;
    },
    hold(key) {
      holds.set(key, (holds.get(key) ?? 0) + 1);
      // Held = mounted, so it is the most recently used (effect-side only).
      const entry = entries.get(key);
      if (entry) touch(key, entry);
    },
    release(key) {
      const count = (holds.get(key) ?? 0) - 1;
      if (count <= 0) holds.delete(key);
      else holds.set(key, count);
    },
    sweep,
    seed(key, specState) {
      const entry = ensure(key);
      const known = knownValuesByEntry.get(entry);
      const updates: Record<string, unknown> = {};
      for (const [path, value] of Object.entries(flattenToPointers(specState ?? {}))) {
        if (entry.seededPaths.has(path) || entry.editedPaths.has(path)) continue;
        updates[path] = value;
        // Recorded BEFORE the update: the subscription must not read the
        // seeded value as a user edit.
        known?.set(path, value);
      }
      const paths = Object.keys(updates);
      if (paths.length === 0) return;
      entry.store.update(updates);
      for (const path of paths) entry.seededPaths.add(path);
    },
    clear(key) {
      entries.delete(key);
    },
    clearMessage(hostId, messageId) {
      for (const key of [...entries.keys()]) {
        // Keys are host:conversation:message:identity. Match the HOST and the
        // message SEGMENT by index: the identity itself contains colons, and a
        // message id is not unique across hosts (two panes may show the same
        // message - clearing one must not wipe the other's live edits).
        const segments = key.split(":");
        if (segments[0] === hostId && segments[2] === messageId) entries.delete(key);
      }
    },
    clearAll() {
      entries.clear();
    },
    get size() {
      return entries.size;
    },
    get keys() {
      return [...entries.keys()];
    },
  };
}
