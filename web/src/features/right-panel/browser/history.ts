/**
 * Per-scope Browser address history: the address bar's autocomplete source.
 *
 * Device-local UI history, not browser state: Agent Browser owns the real
 * page history, this is only the list of URLs the user typed or visited in a
 * scope so the address bar can suggest them again. It is keyed by the same
 * stable scope key as the right-panel store, persisted in localStorage, and
 * bounded. A corrupt payload resets to empty instead of throwing, and a failed
 * write keeps the in-memory list working (private mode / quota).
 *
 * The store is framework-free and takes its storage by injection so the unit
 * suite runs without a DOM; the React hook is a thin `useSyncExternalStore`
 * adapter.
 */
import { useCallback, useSyncExternalStore } from "react";
import { normalizeBrowserUrl, parseWorkspaceRefKey } from "../state/scopeRef";

/** One remembered address. */
export interface HistoryEntry {
  /** Normalized http(s) URL. */
  url: string;
  /** Epoch ms of the last visit. */
  visitedAt: number;
}

/** The storage surface the store needs (`localStorage` satisfies it). */
export interface HistoryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const BROWSER_HISTORY_STORAGE_KEY = "tbai:browser-history:v1";
export const BROWSER_HISTORY_VERSION = 1;

/** Entries kept per scope; the oldest fall off. */
export const BROWSER_HISTORY_LIMIT = 50;

/** Suggestions shown at once by the address bar. */
export const BROWSER_HISTORY_SUGGESTIONS = 8;

/** Shared frozen empty list: a stable reference for `useSyncExternalStore`. */
const EMPTY_HISTORY: readonly HistoryEntry[] = Object.freeze([]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate one persisted entry; null when the URL is not http(s) or the time
 * is not a real timestamp. Never coerces a half-valid entry.
 */
function parseEntry(value: unknown): HistoryEntry | null {
  if (!isRecord(value)) return null;
  const url = typeof value.url === "string" ? normalizeBrowserUrl(value.url) : null;
  if (!url) return null;
  const visitedAt = value.visitedAt;
  if (typeof visitedAt !== "number" || !Number.isFinite(visitedAt) || visitedAt < 0) return null;
  return { url, visitedAt };
}

/**
 * Parse a persisted payload into per-scope lists. One bad scope or entry is
 * dropped while valid siblings survive; a payload that is not an object at all
 * resolves to empty.
 */
export function parsePersistedHistory(
  raw: string | null,
  limit: number = BROWSER_HISTORY_LIMIT,
): Record<string, HistoryEntry[]> {
  const empty: Record<string, HistoryEntry[]> = {};
  if (!raw) return empty;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return empty;
  }
  if (!isRecord(parsed) || parsed.version !== BROWSER_HISTORY_VERSION) return empty;
  const scopes = isRecord(parsed.scopes) ? parsed.scopes : {};
  const result: Record<string, HistoryEntry[]> = {};
  for (const [scopeKey, rawEntries] of Object.entries(scopes)) {
    if (!parseWorkspaceRefKey(scopeKey)) continue;
    if (!Array.isArray(rawEntries)) continue;
    const seen = new Set<string>();
    const entries: HistoryEntry[] = [];
    for (const rawEntry of rawEntries) {
      const entry = parseEntry(rawEntry);
      if (!entry || seen.has(entry.url)) continue;
      seen.add(entry.url);
      entries.push(entry);
      if (entries.length >= limit) break;
    }
    if (entries.length > 0) result[scopeKey] = entries;
  }
  return result;
}

/**
 * Filter one scope's history for a query: case-insensitive substring over the
 * whole URL, most recent first; an empty query is the recent list.
 */
export function filterHistory(
  entries: readonly HistoryEntry[],
  query: string,
  limit: number = BROWSER_HISTORY_SUGGESTIONS,
): HistoryEntry[] {
  const needle = query.trim().toLowerCase();
  const matches =
    needle === "" ? entries : entries.filter((entry) => entry.url.toLowerCase().includes(needle));
  return matches.slice(0, limit);
}

/**
 * One scope's history, newest first, with change notifications.
 *
 * Every method is a pure state transition over the persisted payload: invalid
 * input is ignored, and unrelated scopes are never touched.
 */
export class BrowserHistoryStore {
  private readonly storage: HistoryStorage | null;
  private readonly limit: number;
  private readonly listeners = new Set<() => void>();
  private scopes: Record<string, HistoryEntry[]>;

  constructor(storage: HistoryStorage | null = null, limit: number = BROWSER_HISTORY_LIMIT) {
    this.storage = storage;
    this.limit = limit;
    this.scopes = parsePersistedHistory(this.read(), limit);
  }

  /** Current entries for a scope (stable reference until it changes). */
  list = (scopeKey: string): readonly HistoryEntry[] => this.scopes[scopeKey] ?? EMPTY_HISTORY;

  /** Remember a URL for a scope: normalized, moved to the front, deduped, bounded. */
  record(scopeKey: string, url: string, now: number = Date.now()): void {
    const normalized = normalizeBrowserUrl(url);
    if (!normalized || !parseWorkspaceRefKey(scopeKey)) return;
    const previous = this.scopes[scopeKey] ?? [];
    const entries = [
      { url: normalized, visitedAt: now },
      ...previous.filter((entry) => entry.url !== normalized),
    ].slice(0, this.limit);
    this.scopes = { ...this.scopes, [scopeKey]: entries };
    this.commit();
  }

  /** Forget one URL in one scope (the autocomplete's forget item). */
  forget(scopeKey: string, url: string): void {
    const normalized = normalizeBrowserUrl(url);
    const previous = this.scopes[scopeKey];
    if (!normalized || !previous) return;
    const entries = previous.filter((entry) => entry.url !== normalized);
    if (entries.length === previous.length) return;
    if (entries.length === 0) delete this.scopes[scopeKey];
    else this.scopes[scopeKey] = entries;
    this.scopes = { ...this.scopes };
    this.commit();
  }

  /** Drop one scope's history entirely. */
  clearScope(scopeKey: string): void {
    if (!(scopeKey in this.scopes)) return;
    delete this.scopes[scopeKey];
    this.scopes = { ...this.scopes };
    this.commit();
  }

  /** Drop every scope's history (test reset / explicit user clear). */
  clearAll(): void {
    if (Object.keys(this.scopes).length === 0) return;
    this.scopes = {};
    this.commit();
  }

  /** Autocomplete for a scope: filtered, bounded, most recent first. */
  suggest(
    scopeKey: string,
    query: string,
    limit: number = BROWSER_HISTORY_SUGGESTIONS,
  ): HistoryEntry[] {
    return filterHistory(this.list(scopeKey), query, limit);
  }

  /** Subscribe to any change; returns the unsubscribe function. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Raw persisted payload (test seam) - null when storage is absent. */
  read(): string | null {
    try {
      return this.storage?.getItem(BROWSER_HISTORY_STORAGE_KEY) ?? null;
    } catch {
      return null;
    }
  }

  private commit(): void {
    try {
      this.storage?.setItem(
        BROWSER_HISTORY_STORAGE_KEY,
        JSON.stringify({ version: BROWSER_HISTORY_VERSION, scopes: this.scopes }),
      );
    } catch {
      // Persistence is best-effort; the in-memory list stays authoritative.
    }
    for (const listener of [...this.listeners]) listener();
  }
}

/** `localStorage` when the page has one, else null (SSR / locked-down storage). */
function defaultHistoryStorage(): HistoryStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** The app-wide history store over localStorage. */
export const browserHistory = new BrowserHistoryStore(defaultHistoryStorage());

/**
 * Reactive view of one scope's history. Null scope (unresolved workbench
 * scope) subscribes to nothing and returns the shared empty list.
 */
export function useBrowserHistory(scopeKey: string | null): readonly HistoryEntry[] {
  const subscribe = useCallback(
    (listener: () => void) => (scopeKey ? browserHistory.subscribe(listener) : () => {}),
    [scopeKey],
  );
  const getSnapshot = useCallback(
    () => (scopeKey ? browserHistory.list(scopeKey) : EMPTY_HISTORY),
    [scopeKey],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
