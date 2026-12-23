/**
 * Window-local state for the top workspace-context strip and its contexts.
 *
 * This is deliberately NOT shared preferences: each window owns its own
 * displayed context, open contexts, remembered chat per context, dismissed
 * project tabs, sticky chat placement and per-context draft identity. Zustand
 * state is per JS context (per window); `sessionStorage`
 * (`tbai:context-tabs:v2`) survives a RELOAD of that window but not an app
 * restart. On restart the URL/route is authoritative: open contexts come back
 * from shared tab membership, and the displayed context is re-derived from the
 * active conversation.
 *
 * Folder registry and conversation membership stay shared (backend) and are
 * never written here. Draft identity here is window-local UI state: the
 * composer TEXT stays runtime-owned, the idempotency key is replayed on retry.
 */
import { create } from "zustand";
import { CHATS_CONTEXT, projectContext } from "./workspaceContext";

const STORAGE_KEY = "tbai:context-tabs:v2";
const LEGACY_STORAGE_KEY = "tbai:context-tabs:v1";

/**
 * The engine/model picker state a draft was configured with.
 *
 * Stored per context so a context switch never carries another draft's pick.
 * Window-local UI state - never a shared preference, never a secret.
 */
export interface ContextDraftPick {
  engine: "direct" | "opencode";
  agent: string;
  model: string;
  variant: string;
  autoApprove: boolean;
}

/**
 * One unsent draft, owned by exactly one context.
 *
 * `draftId` is the draft instance identity (mount claim + diagnostics);
 * `clientRequestId` is replayed for every retry of THIS draft so a lost
 * response resolves to the row it may already have created. `materializedKey`
 * records the conversation this draft turned into while its Dockview panel id
 * stays the immutable `chat:new`. `pick` is the draft's own engine/model choice.
 */
export interface ContextDraft {
  draftId: string;
  clientRequestId: string;
  engine: "direct" | "opencode" | null;
  materializedKey: string | null;
  pick: ContextDraftPick | null;
}

export interface ContextTabsState {
  /** Displayed top-level context; null is the standalone `Chats` context. */
  activeContextId: string | null;
  /** Explicitly opened contexts in this window (ordered). */
  openContextIds: string[];
  /** Last chat seen per context, for returning to it. */
  lastChatByContext: Record<string, string>;
  /** Sticky placement: the context a chat's host was mounted in this window. */
  chatContextById: Record<string, string>;
  /** Project tabs hidden in THIS window only (never a folder close). */
  dismissedContextIds: string[];
  /** Per-context draft identity (one draft per context). */
  draftsByContext: Record<string, ContextDraft>;
  setActiveContext: (contextId: string | null) => void;
  /** Ensure a context is mounted/open in this window. */
  openContext: (contextId: string) => void;
  /** Drop an explicitly opened context (it may still hold chats/drafts). */
  closeContext: (contextId: string) => void;
  rememberChat: (contextId: string | null, chatId: string) => void;
  /** Record the sticky placement of a chat host (never migrates mid-session). */
  placeChat: (chatId: string, contextId: string) => void;
  /** Forget a genuinely closed chat's placement. */
  forgetChat: (chatId: string) => void;
  dismissContext: (contextId: string) => void;
  reopenContext: (contextId: string) => void;
  /** Create the context's draft if absent and return it. */
  ensureDraft: (contextId: string) => ContextDraft;
  /** Record the engine chosen for the context's current draft. */
  setDraftEngine: (contextId: string, engine: "direct" | "opencode") => void;
  /** Record the full picker state (engine/model/agent/variant/autoApprove). */
  setDraftPick: (contextId: string, pick: ContextDraftPick) => void;
  /** Bind a materialized conversation to the context's draft only when that record is still the originating draft. */
  bindDraftIfCurrent: (input: {
    contextId: string;
    draftId: string;
    clientRequestId: string;
    conversationId: string;
    engine: "direct" | "opencode";
  }) => boolean;
  /** Replace the context's draft with a fresh identity (new draft after a send). */
  resetDraft: (contextId: string) => ContextDraft;
  /** Drop the context's draft entirely (explicit close of an unsent draft). */
  discardDraft: (contextId: string) => void;
  /**
   * Drop every draft whose materialized conversation was closed.
   *
   * A materialized draft panel keeps hosting the conversation through its
   * alias; if the conversation is closed from anywhere else (legacy strip,
   * shared close, another window), the draft record and its host must go too.
   */
  discardDraftsForConversations: (conversationIds: readonly string[]) => void;
}

interface PersistedShape {
  activeContextId: string | null;
  openContextIds: string[];
  lastChatByContext: Record<string, string>;
  chatContextById: Record<string, string>;
  dismissedContextIds: string[];
  draftsByContext: Record<string, ContextDraft>;
}

/** Shape of the window-local record this store restores (exported for tests). */
export type ContextTabsPersistedShape = PersistedShape;

const DEFAULTS: PersistedShape = {
  activeContextId: null,
  openContextIds: [],
  lastChatByContext: {},
  chatContextById: {},
  dismissedContextIds: [],
  draftsByContext: {},
};

function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `d-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
  }
}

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
  return {
    engine: raw.engine,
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
 * to defaults and never throws. v1 stored raw folder ids (and null for Chats);
 * v2 stores `project:<id>` / `chats`.
 */
export function parseContextTabsRecord(
  current: string | null,
  legacy: string | null,
): ContextTabsPersistedShape {
  try {
    if (current) {
      const parsed = JSON.parse(current) as Partial<PersistedShape>;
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
    if (!legacy) return DEFAULTS;
    const parsed = JSON.parse(legacy) as Record<string, unknown>;
    return {
      ...DEFAULTS,
      activeContextId: normalizeContextId(
        typeof parsed.activeContextId === "string" ? parsed.activeContextId : null,
      ),
      lastChatByContext: normalizeLastChatRecord(parsed.lastChatByContext),
      dismissedContextIds: normalizeContextIds(stringArray(parsed.dismissedContextIds)),
    };
  } catch {
    return DEFAULTS;
  }
}

/** Read this window's record (defensive: never throws). */
function readPersisted(): PersistedShape {
  try {
    return parseContextTabsRecord(
      sessionStorage.getItem(STORAGE_KEY),
      sessionStorage.getItem(LEGACY_STORAGE_KEY),
    );
  } catch {
    return DEFAULTS;
  }
}

function persist(state: PersistedShape): void {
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
      } satisfies PersistedShape),
    );
  } catch {
    // Storage unavailable/full: window-local state still works in memory.
  }
}

function freshDraft(): ContextDraft {
  return {
    draftId: newId(),
    clientRequestId: newId(),
    engine: null,
    materializedKey: null,
    pick: null,
  };
}

export const useContextTabsStore = create<ContextTabsState>((set, get) => ({
  ...readPersisted(),

  setActiveContext: (contextId) => {
    if (get().activeContextId === contextId) return;
    set({ activeContextId: contextId });
    persist(get());
  },

  openContext: (contextId) => {
    if (get().openContextIds.includes(contextId)) return;
    set((state) => ({ openContextIds: [...state.openContextIds, contextId] }));
    persist(get());
  },

  closeContext: (contextId) => {
    if (!get().openContextIds.includes(contextId)) return;
    set((state) => ({
      openContextIds: state.openContextIds.filter((id) => id !== contextId),
    }));
    persist(get());
  },

  rememberChat: (contextId, chatId) => {
    const key = contextId ?? CHATS_CONTEXT;
    if (get().lastChatByContext[key] === chatId) return;
    // Last-seen chat only. PLACEMENT (`chatContextById`) is authoritative from
    // conversation metadata and is never rewritten by panel activation -
    // otherwise two contexts hosting a panel transiently would ping-pong.
    set((current) => ({
      lastChatByContext: { ...current.lastChatByContext, [key]: chatId },
    }));
    persist(get());
  },

  placeChat: (chatId, contextId) => {
    if (get().chatContextById[chatId] === contextId) return;
    set((state) => ({ chatContextById: { ...state.chatContextById, [chatId]: contextId } }));
    persist(get());
  },

  forgetChat: (chatId) => {
    if (!(chatId in get().chatContextById)) return;
    set((state) => {
      const next = { ...state.chatContextById };
      delete next[chatId];
      return { chatContextById: next };
    });
    persist(get());
  },

  dismissContext: (contextId) => {
    set((state) => ({
      dismissedContextIds: [...new Set([...state.dismissedContextIds, contextId])],
      openContextIds: state.openContextIds.filter((id) => id !== contextId),
      activeContextId: state.activeContextId === contextId ? null : state.activeContextId,
    }));
    persist(get());
  },

  reopenContext: (contextId) => {
    set((state) => ({
      dismissedContextIds: state.dismissedContextIds.filter((id) => id !== contextId),
      openContextIds: state.openContextIds.includes(contextId)
        ? state.openContextIds
        : [...state.openContextIds, contextId],
    }));
    persist(get());
  },

  ensureDraft: (contextId) => {
    const existing = get().draftsByContext[contextId];
    // A materialized draft is finished: opening the draft again starts a new
    // identity (its panel keeps the old conversation through the alias).
    if (existing && existing.materializedKey === null) return existing;
    if (existing) return get().resetDraft(contextId);
    const draft = freshDraft();
    set((state) => ({ draftsByContext: { ...state.draftsByContext, [contextId]: draft } }));
    persist(get());
    return draft;
  },

  setDraftEngine: (contextId, engine) => {
    const draft = get().draftsByContext[contextId];
    if (!draft || draft.engine === engine) return;
    set((state) => ({
      draftsByContext: {
        ...state.draftsByContext,
        [contextId]: { ...state.draftsByContext[contextId]!, engine },
      },
    }));
    persist(get());
  },

  setDraftPick: (contextId, pick) => {
    const draft = get().draftsByContext[contextId];
    if (!draft) return;
    set((state) => ({
      draftsByContext: {
        ...state.draftsByContext,
        [contextId]: { ...state.draftsByContext[contextId]!, pick },
      },
    }));
    persist(get());
  },

  bindDraftIfCurrent: ({ contextId, draftId, clientRequestId, conversationId, engine }) => {
    const current = get().draftsByContext[contextId];
    // The async create may resolve after the user replaced the draft: a
    // delayed response must never modify the replacement.
    if (!current || current.draftId !== draftId || current.clientRequestId !== clientRequestId) {
      return false;
    }
    set((state) => ({
      draftsByContext: {
        ...state.draftsByContext,
        [contextId]: { ...current, engine, materializedKey: conversationId },
      },
    }));
    persist(get());
    return true;
  },

  resetDraft: (contextId) => {
    const draft = freshDraft();
    set((state) => ({ draftsByContext: { ...state.draftsByContext, [contextId]: draft } }));
    persist(get());
    return draft;
  },

  discardDraft: (contextId) => {
    if (!(contextId in get().draftsByContext)) return;
    set((state) => {
      const next = { ...state.draftsByContext };
      delete next[contextId];
      return { draftsByContext: next };
    });
    persist(get());
  },

  discardDraftsForConversations: (conversationIds) => {
    const targets = new Set(conversationIds);
    if (targets.size === 0) return;
    const current = get().draftsByContext;
    const doomed = Object.entries(current).filter(
      ([, draft]) => draft.materializedKey !== null && targets.has(draft.materializedKey),
    );
    if (doomed.length === 0) return;
    set((state) => {
      const next = { ...state.draftsByContext };
      for (const [contextId] of doomed) delete next[contextId];
      return { draftsByContext: next };
    });
    persist(get());
  },
}));

/** Read a context's draft without subscribing (non-React callers). */
export function peekContextDraft(contextId: string): ContextDraft | undefined {
  return useContextTabsStore.getState().draftsByContext[contextId];
}

/** Displayed context id: `activeContextId`, with null meaning `Chats`. */
export function displayedContextKey(): string {
  return useContextTabsStore.getState().activeContextId ?? CHATS_CONTEXT;
}

/** Reset window-local context state (tests only). */
export function resetContextTabsForTests(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable */
  }
  useContextTabsStore.setState({ ...DEFAULTS });
}
