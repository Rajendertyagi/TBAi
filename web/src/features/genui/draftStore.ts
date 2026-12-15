/**
 * Per-block GenUI draft persistence in `sessionStorage` (Phase 3, slim).
 *
 * Owner: `web/src/features/genui/`. A half-filled form survives a reload or a
 * remount within the page session. This is per-session draft recovery, NOT
 * app-restart persistence: `sessionStorage` ends when the window closes.
 *
 * Key contract: `tbai.genui.draft.v1:<conversationId>:<messageId>:<identity>`.
 * The HOST is deliberately absent - drafts are shared per conversation, so two
 * panes on the same conversation see the same draft (decided in the parity
 * plan). The message id is present: it is stable within a mode, and a
 * conversation is single-engine (Direct or OpenCode, fixed at materialization
 * - see `features/chat/state/materializeDraft.ts`), so a draft never has to
 * cross modes for the same message. Conversation ids themselves ARE shared
 * across modes (Direct `remoteId` and OpenCode `custom.conversationId` are
 * both the TBAi conversation id).
 *
 * Clearing rule: a draft is cleared only after the submission is confirmed
 * successful (`isConfirmedSuccess`), on Reset State, on message removal, or
 * on expiry - never at click time. A failed send keeps the draft.
 *
 * Sensitive fields are never persisted: paths bound to a password `Input`
 * (exact path and descendants) are excluded on save AND on restore.
 *
 * Storage failures degrade, never throw: a denied `sessionStorage` or an
 * exceeded quota drops the draft; the form keeps working.
 */

import { GENUI_DRAFT_TTL_MS, GENUI_MAX_DRAFT_BYTES } from "@/config/markdown";

/** The minimal storage surface drafts need (real `sessionStorage` fits). */
export interface DraftStorage {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** One stored draft: edited pointer values plus when they were saved. */
export interface StoredDraft {
  readonly values: Readonly<Record<string, unknown>>;
  readonly savedAt: number;
}

export type DraftSaveResult =
  | { readonly ok: true; readonly reason: null }
  | { readonly ok: false; readonly reason: "too-large" | "unavailable" };

const KEY_PREFIX = "tbai.genui.draft.v1";

/**
 * The storage key for one block's draft.
 *
 * @param conversationId The TBAi conversation id (shared across modes).
 * @param messageId The message id in the current mode.
 * @param identity The fence identity (`fence:<partKey>:<offset>`).
 * @returns The key, or null when any part is missing (no persistence then).
 */
export function draftStorageKey(
  conversationId: string | null,
  messageId: string,
  identity: string | null,
): string | null {
  if (conversationId === null || conversationId === "" || messageId === "" || identity === null) {
    return null;
  }
  return `${KEY_PREFIX}:${conversationId}:${messageId}:${identity}`;
}

/**
 * The default storage, resolved lazily: merely ACCESSING `sessionStorage`
 * can throw in locked-down contexts, and that must degrade, not crash.
 *
 * @returns The session storage, or null when unavailable.
 */
function defaultStorage(): DraftStorage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Serializes a draft.
 *
 * @param values Edited pointer values (already sensitive-filtered).
 * @param savedAt Save timestamp (ms epoch).
 * @returns The stored JSON text.
 */
export function serializeDraft(values: Readonly<Record<string, unknown>>, savedAt: number): string {
  return JSON.stringify({ v: 1, savedAt, values });
}

/**
 * Parses and validates a stored draft.
 *
 * @param raw The stored text, or null.
 * @param now Current time (ms epoch), for the expiry check.
 * @returns The draft, or null when absent, corrupt, or expired.
 */
export function parseDraft(raw: string | null, now: number): StoredDraft | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  if (record.v !== 1) return null;
  if (typeof record.savedAt !== "number" || !Number.isFinite(record.savedAt)) return null;
  if (now - record.savedAt > GENUI_DRAFT_TTL_MS) return null;
  const values = record.values;
  if (values === null || typeof values !== "object" || Array.isArray(values)) return null;
  return { values: values as Record<string, unknown>, savedAt: record.savedAt };
}

/** Normalizes a binding path to a leading-slash JSON pointer. */
function normalizePointer(path: string): string {
  return path.startsWith("/") ? path : `/${path}`;
}

/** The sensitive bindings a spec declares: absolute paths and item fields. */
export interface SensitiveBindings {
  /** Absolute state paths bound to password inputs (`$bindState`). */
  readonly paths: readonly string[];
  /**
   * Field names bound via `$bindItem` (inside a `repeat`): the concrete path
   * depends on the item index, so filtering works by leaf name and by
   * dropping array values wholesale.
   */
  readonly itemFields: readonly string[];
}

/**
 * Removes sensitive entries from draft values.
 *
 * An entry is dropped when it overlaps a sensitive path in EITHER direction:
 * the entry is the sensitive path or below it, or the entry is an ANCESTOR
 * of it (arrays flatten to leaves, so `/items` carries `/items/0/password`
 * inside it). When the spec binds a password via `$bindItem`, array values
 * and entries whose leaf name matches the bound field are dropped too.
 *
 * @param values Pointer values to filter.
 * @param sensitive The sensitive bindings (see {@link collectSensitiveBindings}).
 * @returns A new record without the sensitive entries.
 */
export function filterSensitivePaths(
  values: Readonly<Record<string, unknown>>,
  sensitive: SensitiveBindings,
): Record<string, unknown> {
  const roots = sensitive.paths.map(normalizePointer);
  if (roots.length === 0 && sensitive.itemFields.length === 0) return { ...values };
  const kept: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(values)) {
    const overlaps = roots.some(
      (root) => path === root || path.startsWith(`${root}/`) || root.startsWith(`${path}/`),
    );
    const leaf = path.split("/").pop() ?? "";
    const itemSensitive =
      sensitive.itemFields.length > 0 &&
      (Array.isArray(value) || sensitive.itemFields.includes(leaf));
    if (!overlaps && !itemSensitive) kept[path] = value;
  }
  return kept;
}

/**
 * Collects the bindings bound to password inputs in a spec.
 *
 * Walks the spec generically (elements nest under `children` and other
 * containers): an element of type `Input` whose `type` prop is `"password"`
 * contributes its `value` prop's `$bindState` path (normalized to a
 * leading-slash pointer) and/or its `$bindItem` field name.
 *
 * @param spec The rendered spec (any shape; non-objects yield nothing).
 * @returns The sensitive bindings.
 */
export function collectSensitiveBindings(spec: unknown): SensitiveBindings {
  const paths: string[] = [];
  const itemFields: string[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    if (record.type === "Input") {
      const props = record.props;
      if (props !== null && typeof props === "object") {
        const propRecord = props as Record<string, unknown>;
        // HTML input types are case-insensitive; a dynamic `{$state: ...}`
        // type cannot be known statically and is not collected.
        if (typeof propRecord.type === "string" && propRecord.type.toLowerCase() === "password") {
          const value = propRecord.value;
          if (value !== null && typeof value === "object") {
            const binding = value as Record<string, unknown>;
            const bound = binding.$bindState;
            if (typeof bound === "string" && bound !== "") paths.push(normalizePointer(bound));
            const item = binding.$bindItem;
            if (typeof item === "string" && item !== "") {
              itemFields.push(normalizePointer(item).split("/").pop() ?? item);
            }
          }
        }
      }
    }
    for (const child of Object.values(record)) visit(child);
  };
  visit(spec);
  return { paths, itemFields };
}

/**
 * Loads a draft, removing it when corrupt or expired.
 *
 * @param key The draft storage key.
 * @param now Current time (ms epoch).
 * @param storage Storage to read (defaults to `sessionStorage`).
 * @returns The draft values, or null when nothing usable is stored.
 */
export function loadDraft(
  key: string,
  now: number,
  storage: DraftStorage | null = defaultStorage(),
): StoredDraft | null {
  if (storage === null) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  const draft = parseDraft(raw, now);
  if (draft === null && raw !== null) clearDraft(key, storage);
  return draft;
}

/**
 * Saves a draft, enforcing the size cap.
 *
 * @param key The draft storage key.
 * @param values Edited pointer values (already sensitive-filtered).
 * @param now Current time (ms epoch).
 * @param storage Storage to write (defaults to `sessionStorage`).
 * @returns Ok, or why the draft was dropped (too large / storage unavailable).
 */
export function saveDraft(
  key: string,
  values: Readonly<Record<string, unknown>>,
  now: number,
  storage: DraftStorage | null = defaultStorage(),
): DraftSaveResult {
  if (storage === null) return { ok: false, reason: "unavailable" };
  const text = serializeDraft(values, now);
  if (new TextEncoder().encode(text).length > GENUI_MAX_DRAFT_BYTES) {
    clearDraft(key, storage);
    return { ok: false, reason: "too-large" };
  }
  try {
    storage.setItem(key, text);
  } catch (error) {
    // A failed save must not leave the PREVIOUS draft behind to be restored
    // as if current. Quota failures report as too-large (the draft did not
    // fit); anything else is storage being unavailable.
    clearDraft(key, storage);
    const name = error instanceof Error ? error.name : "";
    // Chromium: QuotaExceededError; Firefox: NS_ERROR_DOM_QUOTA_REACHED;
    // legacy Safari: QUOTA_EXCEEDED_ERR. Case-insensitive covers all three.
    return { ok: false, reason: /quota/i.test(name) ? "too-large" : "unavailable" };
  }
  return { ok: true, reason: null };
}

/**
 * Removes every stored draft. Exists for test isolation (a fresh simulated
 * browser session); production code clears drafts by key.
 *
 * @param storage Storage to write (defaults to `sessionStorage`).
 */
export function clearAllDrafts(storage: DraftStorage | null = defaultStorage()): void {
  if (storage === null) return;
  try {
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(KEY_PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    // Degrade silently, like every other draft storage operation.
  }
}

/**
 * Removes a draft. Never throws.
 *
 * @param key The draft storage key.
 * @param storage Storage to write (defaults to `sessionStorage`).
 */
export function clearDraft(key: string, storage: DraftStorage | null = defaultStorage()): void {
  if (storage === null) return;
  try {
    storage.removeItem(key);
  } catch {
    // Degrade silently: a denied store must never break the form.
  }
}
