/**
 * SessionStorage codec for the window-local workspace-context record.
 *
 * Extracted from `contextTabsStore.ts` (R2d module-size split); behavior is
 * unchanged. The record is UI state only - never shared preferences, never
 * secrets. Parsing is defensive: a corrupt or older blob falls back to
 * defaults and never throws.
 *
 * `tbai:context-tabs:v2` is the current record; `tbai:context-tabs:v1` is read
 * once as a migration source and never rewritten.
 */
import { CHATS_CONTEXT, projectContext } from "./workspaceContext";

const STORAGE_KEY = "tbai:context-tabs:v2";
const LEGACY_STORAGE_KEY = "tbai:context-tabs:v1";

/**
 * The complete generation configuration a draft owns (H3).
 *
 * Stored per draft so switching contexts or opening multiple drafts never
 * leaks Direct provider/model/reasoning or OpenCode agent/model/variant/autoApprove
 * across drafts. Window-local UI state - never a shared preference, never a secret.
 */
export interface ContextDraftPick {
  engine: "direct" | "opencode";
  providerId: string | null;
  modelId: string | null;
  reasoningLevel: string | null;
  agent: string;
  model: string;
  variant: string;
  autoApprove: boolean;
}

/**
 * One unsent draft, owned by exactly one context.
 *
 * `draftId` is the immutable Dockview panel & logical draft identity (`draft:<draftId>`);
 * `clientRequestId` is replayed for every retry of THIS draft so a lost
 * response resolves to the row it may already have created. `pick` is the
 * draft's own complete generation configuration.
 */
export interface ContextDraft {
  draftId: string;
  clientRequestId: string;
  engine: "direct" | "opencode" | null;
  materializedKey: string | null;
  pick: ContextDraftPick | null;
}

/** The persisted half of the context store. */
export interface ContextTabsPersistedShape {
  activeContextId: string | null;
  openContextIds: string[];
  lastChatByContext: Record<string, string>;
  chatContextById: Record<string, string>;
  dismissedContextIds: string[];
  draftsByContext: Record<string, ContextDraft>;
}

/** Restored state when no record exists. */
export const DEFAULT_CONTEXT_TABS: ContextTabsPersistedShape = {
  activeContextId: null,
  openContextIds: [],
  lastChatByContext: {},
  chatContextById: {},
  dismissedContextIds: [],
  draftsByContext: {},
};

function asDraft(value: unknown): ContextDraft | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.draftId !== "string" || raw.draftId.length === 0) return null;
  if (typeof raw.clientRequestId !== "string" || raw.clientRequestId.length === 0) return null;
  const engine =
    raw.engine === "direct" || raw.engine === "opencode"
      ? (raw.engine as "direct" | "opencode")
      : null;
  return {
    draftId: raw.draftId,
    clientRequestId: raw.clientRequestId,
    engine,
    materializedKey: typeof raw.materializedKey === "string" ? raw.materializedKey : null,
    pick: asPick(raw.pick),
  };
}

function asPick(value: unknown): ContextDraftPick | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (raw.engine !== "direct" && raw.engine !== "opencode") return null;
  const text = (entry: unknown): string => (typeof entry === "string" ? entry : "");
  const nullableText = (entry: unknown): string | null =>
    typeof entry === "string" && entry.length > 0 ? entry : null;
  return {
    engine: raw.engine,
    providerId: nullableText(raw.providerId),
    modelId: nullableText(raw.modelId),
    reasoningLevel: nullableText(raw.reasoningLevel),
    agent: text(raw.agent),
    model: text(raw.model),
    variant: text(raw.variant),
    autoApprove: raw.autoApprove === true,
  };
}

function stringRecord(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof value !== "object" || value === null) return out;
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") out[key] = entry;
  }
  return out;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
}

/**
 * Normalize a persisted context id to the context-key form.
 *
 * v1 stored raw folder ids (and null for Chats). v2 stores `project:<id>` /
 * `chats`. Reading either shape must mean the same context, so a legacy value
 * is migrated on read instead of being silently treated as unknown.
 */
function normalizeContextId(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (value === CHATS_CONTEXT || value.startsWith("project:")) return value;
  return projectContext(value);
}

function normalizeContextIds(values: readonly string[]): string[] {
  const out: string[] = [];
  for (const value of values) {
    const normalized = normalizeContextId(value);
    if (normalized && !out.includes(normalized)) out.push(normalized);
  }
  return out;
}

/** lastChatByContext: keys are contexts, values are chat ids. */
function normalizeLastChatRecord(value: unknown): Record<string, string> {
  const raw = stringRecord(value);
  const out: Record<string, string> = {};
  for (const [key, chatId] of Object.entries(raw)) {
    const context = normalizeContextId(key) ?? CHATS_CONTEXT;
    out[context] = chatId;
  }
  return out;
}

/** chatContextById: keys are chat ids, values are contexts. */
function normalizePlacementRecord(value: unknown): Record<string, string> {
  const raw = stringRecord(value);
  const out: Record<string, string> = {};
  for (const [chatId, context] of Object.entries(raw)) {
    const normalized = normalizeContextId(context);
    if (normalized) out[chatId] = normalized;
  }
  return out;
}

function normalizeDrafts(value: Record<string, ContextDraft>): Record<string, ContextDraft> {
  const out: Record<string, ContextDraft> = {};
  for (const [key, draft] of Object.entries(value)) {
    const context = normalizeContextId(key) ?? CHATS_CONTEXT;
    out[context] = draft;
  }
  return out;
}

/**
 * Parse a window-local record (v2) or migrate the v1 record.
 *
 * Pure and exported so the migration contract is testable without module-init
 * ordering or a mutated global `sessionStorage`: a corrupt/old blob falls back
 * to defaults and never throws.
 */
export function parseContextTabsRecord(
  current: string | null,
  legacy: string | null,
): ContextTabsPersistedShape {
  try {
    if (current) {
      const parsed = JSON.parse(current) as Partial<ContextTabsPersistedShape>;
      const drafts: Record<string, ContextDraft> = {};
      if (parsed.draftsByContext && typeof parsed.draftsByContext === "object") {
        for (const [context, value] of Object.entries(parsed.draftsByContext)) {
          const draft = asDraft(value);
          if (draft) drafts[context] = draft;
        }
      }
      return {
        activeContextId: normalizeContextId(parsed.activeContextId),
        openContextIds: normalizeContextIds(stringArray(parsed.openContextIds)),
        lastChatByContext: normalizeLastChatRecord(parsed.lastChatByContext),
        chatContextById: normalizePlacementRecord(parsed.chatContextById),
        dismissedContextIds: normalizeContextIds(stringArray(parsed.dismissedContextIds)),
        // A materialized draft is FINISHED: its conversation restores through
        // shared membership as a canonical panel, and its `chat:new` runtime
        // (a new-thread runtime by construction) must not come back pretending
        // to host it. Unsent drafts are kept with their identity.
        draftsByContext: Object.fromEntries(
          Object.entries(normalizeDrafts(drafts)).filter(([, draft]) => !draft.materializedKey),
        ),
      };
    }
    // v1 -> v2: the selection and dismissals carry over; open contexts and
    // placements are seeded from actual chats by the reconciler.
    if (!legacy) return DEFAULT_CONTEXT_TABS;
    const parsed = JSON.parse(legacy) as Record<string, unknown>;
    return {
      ...DEFAULT_CONTEXT_TABS,
      activeContextId: normalizeContextId(
        typeof parsed.activeContextId === "string" ? parsed.activeContextId : null,
      ),
      lastChatByContext: normalizeLastChatRecord(parsed.lastChatByContext),
      dismissedContextIds: normalizeContextIds(stringArray(parsed.dismissedContextIds)),
    };
  } catch {
    return DEFAULT_CONTEXT_TABS;
  }
}

/** Read this window's record (defensive: never throws). */
export function readContextTabsRecord(): ContextTabsPersistedShape {
  try {
    return parseContextTabsRecord(
      sessionStorage.getItem(STORAGE_KEY),
      sessionStorage.getItem(LEGACY_STORAGE_KEY),
    );
  } catch {
    return DEFAULT_CONTEXT_TABS;
  }
}

/** Write this window's record (never throws). */
export function persistContextTabsRecord(state: ContextTabsPersistedShape): void {
  try {
    sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        activeContextId: state.activeContextId,
        openContextIds: state.openContextIds,
        lastChatByContext: state.lastChatByContext,
        chatContextById: state.chatContextById,
        dismissedContextIds: state.dismissedContextIds,
        draftsByContext: state.draftsByContext,
      } satisfies ContextTabsPersistedShape),
    );
  } catch {
    // Storage unavailable/full: window-local state still works in memory.
  }
}

/** Remove this window's record (tests / explicit reset). */
export function clearContextTabsRecord(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable */
  }
}
