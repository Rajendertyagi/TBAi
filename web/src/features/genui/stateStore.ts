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

/** The per-block state key: a fence identity is only unique within a message. */
export function blockStateKey(messageId: string, identity: string): string {
  return `${messageId}:${identity}`;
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
  /** Evicts down to capacity. Call from an effect, never from render. */
  sweep(): void;
  /** Merge the spec's state defaults into the block store. */
  seed(key: string, specState: Record<string, unknown> | undefined): void;
  /** Drop one block (message removed, or Reset State). */
  clear(key: string): void;
  /** Drop every block belonging to one message (the message was removed). */
  clearMessage(messageId: string): void;
  clearAll(): void;
  readonly size: number;
  readonly keys: readonly string[];
}

/**
 * Creates the bounded per-block state cache.
 *
 * @param capacity Maximum live stores; the least recently used is evicted.
 * @returns The cache.
 */
export function createGenUIStateCache(capacity: number): GenUIStateCache {
  const entries = new Map<string, GenUIStateEntry>();
  /** Last value this cache knows for a path: a difference means an edit. */
  const knownValues = new WeakMap<GenUIStateEntry, Map<string, unknown>>();

  function touch(key: string, entry: GenUIStateEntry): GenUIStateEntry {
    entries.delete(key);
    entries.set(key, entry);
    return entry;
  }

  function ensure(key: string, initialState?: Record<string, unknown>): GenUIStateEntry {
    const existing = entries.get(key);
    if (existing) return touch(key, existing);
    const store = createStateStore(initialState ?? {});
    const entry: GenUIStateEntry = {
      store,
      seededPaths: new Set<string>(),
      editedPaths: new Set<string>(),
      submitted: false,
    };
    const known = new Map<string, unknown>(
      Object.entries(flattenToPointers(store.getSnapshot() as Record<string, unknown>)),
    );
    knownValues.set(entry, known);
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
    entries.set(key, entry);
    return entry;
  }

  function sweep(): void {
    while (entries.size > capacity) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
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
    sweep,
    seed(key, specState) {
      const entry = ensure(key);
      const known = knownValues.get(entry);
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
    clearMessage(messageId) {
      const prefix = `${messageId}:`;
      for (const key of [...entries.keys()]) {
        if (key.startsWith(prefix)) entries.delete(key);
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
