import { getWelcomeEngineSnapshot } from "./welcomeEngine";
import { useSettingsStore } from "@/features/providers/state/providersStore";
import { logger } from "../../../lib/logger";
import { apiFetch } from "../../../lib/platform";
import { CHATS_CONTEXT, scopeForContext } from "../../workspace/state/workspaceContext";
import { peekContextDraft, useContextTabsStore } from "../../workspace/state/contextTabsStore";

/**
 * Single owner of draft materialization (Phase 4, R2e per-context).
 *
 * Both first-send paths — the Direct runtime's `adapter.initialize()` and
 * the OpenCode draft custom send — converge here, so one draft resolves to
 * exactly one bound conversation. The snapshot is captured ONCE per send
 * (immutable afterwards): the engine chosen for materialization stays stable
 * for that first send, and no mutable welcome-engine state is re-read after
 * the decision. The owner also records id→engine for `handleThreadIdChange`
 * so tab binding cannot observe a different engine than the row was created
 * with (take-once; row reconciliation remains the backstop).
 *
 * A draft belongs to exactly one workspace context (`chats` or
 * `project:<folderId>`). Its scope comes from that context, never from the
 * mutable welcome-scope store, so switching the displayed tab can never
 * retarget an unsent draft to another project. The idempotency key is owned by
 * the same per-context draft record and is replayed on every retry.
 */

export interface DraftSnapshot {
  engine: "direct" | "opencode";
  providerId: string | null;
  modelId: string | null;
  reasoningLevel: string | null;
  workspaceMode: "simple" | "project";
  workspaceFolderId: string | null;
  opencodeAgent: string | null;
  opencodeModel: string | null;
  opencodeVariant: string | null;
  opencodeAutoApprove: boolean;
  clientRequestId: string;
  /** The exact draft instance that produced this send (never its project alone). */
  draftId: string;
  /** The context that owns this draft (never changes for this snapshot). */
  contextId: string;
}

/**
 * The draft identity of a context, creating it on first use. A draft that
 * already materialized is finished: opening the draft again starts a new
 * identity (the materialized panel keeps its old key through the alias).
 */
function draftFor(contextId: string) {
  return useContextTabsStore.getState().ensureDraft(contextId);
}

/** Stable idempotency key of the context's current draft. */
export function currentDraftClientRequestId(contextId: string = CHATS_CONTEXT): string {
  return draftFor(contextId).clientRequestId;
}

/** Project the context's draft identity to a create request. */
export function draftScopeFor(contextId: string): {
  workspaceMode: "simple" | "project";
  workspaceFolderId: string | null;
} {
  const scope = scopeForContext(contextId);
  return {
    workspaceMode: scope.mode,
    workspaceFolderId: scope.folderId,
  };
}

// id→engine record written at materialization. Read nondestructively by
// runtime guards (tab binding, send interception) so independent readers
// never race each other; entries expire via the cap, never by consumption.
const materializedEngines = new Map<string, "direct" | "opencode">();
const ENGINE_RECORD_LIMIT = 50;

/** Engine the single owner used when materializing this conversation (take-once). */
export function takeMaterializedEngine(conversationId: string): "direct" | "opencode" | null {
  const engine = peekMaterializedEngine(conversationId);
  materializedEngines.delete(conversationId);
  return engine;
}

/** Non-destructive read of the owner record (see above). */
export function peekMaterializedEngine(conversationId: string): "direct" | "opencode" | null {
  return materializedEngines.get(conversationId) ?? null;
}

function recordMaterializedEngine(conversationId: string, engine: "direct" | "opencode"): void {
  if (materializedEngines.size >= ENGINE_RECORD_LIMIT) {
    const oldest = materializedEngines.keys().next().value;
    if (oldest !== undefined) materializedEngines.delete(oldest);
  }
  materializedEngines.set(conversationId, engine);
}

/**
 * The draft instance a materialization request originated from.
 *
 * A delayed create response must bind to THIS instance, never to a replacement
 * draft that now occupies the same project context. Keyed by the created
 * conversation id (the only id the delayed callbacks carry).
 */
export interface DraftOrigin {
  contextId: string;
  draftId: string;
  clientRequestId: string;
  engine: "direct" | "opencode";
}

const draftOrigins = new Map<string, DraftOrigin>();

/** Non-destructive read of a conversation's draft origin (binding guard). */
export function peekDraftOrigin(conversationId: string): DraftOrigin | undefined {
  return draftOrigins.get(conversationId);
}

function recordDraftOrigin(conversationId: string, origin: DraftOrigin): void {
  if (draftOrigins.size >= ENGINE_RECORD_LIMIT) {
    const oldest = draftOrigins.keys().next().value;
    if (oldest !== undefined) draftOrigins.delete(oldest);
  }
  draftOrigins.set(conversationId, origin);
}

/**
 * One immutable read of everything a draft send needs. Direct picks come
 * from the one-shot picker state; OpenCode picks from the welcome-engine
 * store. Absent stays absent (server concretizes nothing — Phase 2).
 *
 * The workspace scope is the OWNING context's, not the welcome store's: the
 * draft belongs to the context it was opened in.
 */
export function captureDraftSnapshot(contextId: string = CHATS_CONTEXT): DraftSnapshot {
  let draft: {
    engine?: string;
    agent?: string | null;
    model?: string | null;
    variant?: string | null;
    autoApprove?: unknown;
  } = {};
  try {
    draft = getWelcomeEngineSnapshot();
  } catch {
    /* welcome stores unavailable — fall back to a disposable direct chat */
  }
  const pick = useSettingsStore.getState();
  // The owning context's recorded pick is authoritative for the engine: the
  // shared picker store can be reset by a route change, the draft record cannot.
  const identity = draftFor(contextId);
  const engine = identity.pick?.engine ?? (draft.engine === "opencode" ? "opencode" : "direct");
  const scope = draftScopeFor(contextId);
  const snapshot: DraftSnapshot = {
    engine,
    providerId: engine === "direct" ? (pick.selectedProviderId ?? null) : null,
    modelId: engine === "direct" ? (pick.selectedModelId ?? null) : null,
    reasoningLevel: engine === "direct" ? (pick.selectedReasoningLevel ?? null) : null,
    workspaceMode: scope.workspaceMode,
    workspaceFolderId: scope.workspaceFolderId,
    opencodeAgent: engine === "opencode" ? draft.agent || null : null,
    opencodeModel: engine === "opencode" ? draft.model || null : null,
    opencodeVariant: engine === "opencode" ? draft.variant || null : null,
    // `=== true`, not the value itself: only an explicit boolean true arms
    // the shield (same fail-closed rule as the config read).
    opencodeAutoApprove: engine === "opencode" ? draft.autoApprove === true : false,
    clientRequestId: identity.clientRequestId,
    draftId: identity.draftId,
    contextId,
  };
  // The engine decision is a load-bearing branch (it decides which surface runs
  // the send) and was previously invisible; record it with the idempotency key
  // so a draft's whole life can be followed from snapshot to row.
  logger.info("chat", "draft.snapshot", {
    engine,
    context: contextId,
    workspaceMode: snapshot.workspaceMode,
    hasFolder: snapshot.workspaceFolderId !== null,
    clientRequestId: snapshot.clientRequestId,
  });
  return snapshot;
}

async function postConversations(body: Record<string, unknown>): Promise<{ id: string }> {
  const res = await apiFetch("/api/conversations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    throw new Error(
      `Failed to create conversation (${res.status}): ${(detail as { error?: string }).error ?? "unknown error"}`,
    );
  }
  const conv = (await res.json()) as { id?: string };
  if (!conv.id) throw new Error("Conversation creation returned no id");
  return { id: conv.id };
}

/**
 * Materialize the snapshot into exactly one conversation row.
 *
 * The intended scope is PRESERVED: a failed project create is never retried as
 * a standalone chat. A missing/deleted project folder is an actionable error
 * the caller surfaces while keeping the draft text; a network/HTTP failure is
 * retryable with the SAME idempotency key, so a create that committed but whose
 * response was lost resolves to its row on retry instead of minting a second
 * one. No thread/runtime binding here — the caller binds after it owns the id.
 */
export async function materializeDraft(snapshot: DraftSnapshot): Promise<{ id: string }> {
  const body: Record<string, unknown> = {
    title: "New Conversation",
    workspaceMode: snapshot.workspaceMode,
    workspaceFolderId: snapshot.workspaceFolderId,
    engine: snapshot.engine,
    providerId: snapshot.providerId,
    modelId: snapshot.modelId,
    reasoningLevel: snapshot.reasoningLevel,
    opencodeAgent: snapshot.opencodeAgent,
    opencodeModel: snapshot.opencodeModel,
    opencodeVariant: snapshot.opencodeVariant,
    opencodeAutoApprove: snapshot.opencodeAutoApprove,
    clientRequestId: snapshot.clientRequestId,
  };
  logger.info("chat", "draft.materialize_start", {
    engine: snapshot.engine,
    context: snapshot.contextId,
    workspaceMode: snapshot.workspaceMode,
    clientRequestId: snapshot.clientRequestId,
  });
  try {
    const created = await postConversations(body);
    recordMaterializedEngine(created.id, snapshot.engine);
    recordDraftOrigin(created.id, {
      contextId: snapshot.contextId,
      draftId: snapshot.draftId,
      clientRequestId: snapshot.clientRequestId,
      engine: snapshot.engine,
    });
    // Bind the row to the ORIGINATING draft INSTANCE (id + request id), never
    // merely to its project: a delayed response may resolve after the user
    // replaced the draft, and must then modify nothing. Only a Direct (chat)
    // draft keeps its `chat:new` panel as the host; an OpenCode draft hands off
    // to the agent surface, so the draft record is finished instead (see
    // `resolveDraftId`).
    if (snapshot.engine !== "opencode") {
      useContextTabsStore.getState().bindDraftIfCurrent({
        contextId: snapshot.contextId,
        draftId: snapshot.draftId,
        clientRequestId: snapshot.clientRequestId,
        conversationId: created.id,
        engine: snapshot.engine,
      });
    }
    logger.info("chat", "draft.materialized", {
      conversationId: created.id,
      engine: snapshot.engine,
      context: snapshot.contextId,
      clientRequestId: snapshot.clientRequestId,
      draftId: snapshot.draftId,
    });
    return created;
  } catch (err) {
    // Key retained: a retry replays the same identity so a commit the client
    // never saw still resolves to one row. Scope retained: no standalone
    // fallback.
    logger.error("chat", "draft.materialize_failed", {
      engine: snapshot.engine,
      context: snapshot.contextId,
      workspaceMode: snapshot.workspaceMode,
      clientRequestId: snapshot.clientRequestId,
      message: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

/** Context id of a standalone draft (kept explicit for callers/tests). */
export const DEFAULT_DRAFT_CONTEXT = CHATS_CONTEXT;

/** Non-React read of the current draft (binding/diagnostics). */
export function peekDraft(contextId: string) {
  return peekContextDraft(contextId);
}
