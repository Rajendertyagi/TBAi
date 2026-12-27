import type { AppendMessage } from "@assistant-ui/react";
import {
  isFormAlreadySettledError,
  isFormNotFoundError,
  isPermissionNotFoundError,
  isUnauthorizedError,
  type FormInfo,
  type PermissionRequest,
  type SessionFormReplyInput,
  type SessionInboxUser,
  type SessionPromptInput,
  type V2Event,
} from "@opencode/client";
import { logger } from "@/lib/logger";
import {
  OPENCODE_V2_INITIAL_RECONNECT_DELAY_MS,
  OPENCODE_V2_LIFECYCLE_RECOVERY_ATTEMPTS,
  OPENCODE_V2_MAX_RECONNECT_ATTEMPTS,
  OPENCODE_V2_MAX_RECONNECT_DELAY_MS,
  OPENCODE_V2_POST_CANCEL_PROBE_DELAY_MS,
  OPENCODE_V2_PROMPT_ADMISSION_TIMEOUT_MS,
  OPENCODE_V2_READY_TIMEOUT_MS,
  OPENCODE_V2_RECONCILE_SILENCE_DELAYS_MS,
  OPENCODE_V2_STREAM_IDLE_TIMEOUT_MS,
} from "@/features/opencode/config";
import {
  AUTO,
  AUTO_RESPONSE,
  MANUAL,
  shouldAutoApprove,
} from "@/features/permissions/permissionPolicy";
import { getAutoPolicy } from "./sessionAutoPolicy";
import { useConversationActivityStore } from "@/features/chat/state/conversationActivity";
import { reconcileOpenCodeSessionDirectory } from "./sessionBootstrap";
import { RetentionSet } from "./sync/retention";
import { createSessionMessageLoader } from "./sync/sessionMessageLoader";
import { coveredTextPartIds, shouldReplayBuffered } from "./sync/historyReplay";
import {
  createInitialV2ThreadState,
  isLifecycleEvidenceEligible,
  mapEventError,
  reduceV2ThreadState,
} from "./v2Events";
import { toV2PromptInput } from "./v2MessageProjection";
import { projectV2Permission } from "./v2Permissions";
import {
  attachV2PromptMessageId,
  createV2MessageId,
  isLocalV2MessageId,
  optimisticMessage,
  V2_PROMPT_MESSAGE_ID_KEY,
} from "./sync/optimistic";
import {
  createPromptsInFlight,
  type PromptsInFlight,
  type PromptsInFlightRestorePoint,
  type V2PromptAdmissionResult,
  type V2PromptCapacitySnapshot,
  type V2PromptSubmission,
} from "./sync/promptsInFlight";
import {
  createExecutionFactsStore,
  type V2ExecutionFactsSnapshot,
  type V2ExecutionFactsStore,
} from "./sync/executionFacts";
import {
  createCancellationFactsStore,
  type V2CancellationFactsSnapshot,
  type V2CancellationFactsStore,
} from "./sync/cancellationFacts";
import {
  projectLifecycle,
  type V2LifecycleHealth,
  type V2LifecycleProjection,
} from "./sync/lifecycleProjection";
import { AttemptSupersededError, createAttempt, type Attempt } from "./sync/attempt";
import { StartupTimeoutError, withDeadline } from "./sync/startupGate";
import {
  createEventPipeline,
  isHydrationHeldEvent,
  type EventPipelineHost,
} from "./sync/eventPipeline";
import {
  clientErrorReason,
  errorStatus,
  isAlreadySettled,
  isDefinitiveFailure as clientIsDefinitiveFailure,
} from "./clientErrors";
import type { OpenCodeV2Client, OpenCodeV2Generation } from "./v2Client";
import type {
  V2ActivityState,
  V2DesiredSelection,
  // V2ExecutionState,
  V2HistoryMerge,
  V2InboxRecord,
  V2MessageState,
  V2ModelSelection,
  V2SafeError,
  V2ThreadAction,
  V2ThreadState,
} from "./v2Types";

const V2_ABORTED_MESSAGE = "OpenCode V2 request was aborted";
const V2_DEFINITIVE_FAILURE_MESSAGE = "OpenCode V2 prompt was definitively rejected";
const V2_RECOVERY_REQUIRED_MESSAGE = "OpenCode V2 staged recovery must complete before admission";
const V2_DISPOSED_MESSAGE = "OpenCode V2 runtime was disposed";
const V2_EXHAUSTED_MESSAGE = "OpenCode V2 runtime stopped reconnecting";
/**
 * First silence threshold of the product ladder.
 *
 * Used only when an injected ladder is empty (tests always provide one): the
 * wake-trigger age check and the timer fallback must not invent a second copy
 * of the product's first delay.
 */
const V2_FIRST_SILENCE_DELAY_MS = OPENCODE_V2_RECONCILE_SILENCE_DELAYS_MS[0];

export type V2PromptOptions = {
  readonly messageId?: string;
  readonly model?: V2ModelSelection;
  readonly agent?: string;
  readonly delivery?: "steer" | "queue";
};

export type V2PromptSendError =
  | { readonly kind: "definitive-failure"; readonly error: V2SafeError }
  | {
      /**
       * The server may have taken the prompt, and the wire cannot say which.
       *
       * This is NOT a rejection. TBAi does not automatically resubmit the
       * original prompt because delivery/admission is unproven and a retry
       * could duplicate side effects; server-side same-ID idempotency is
       * unverified and not relied upon. The honest answer is "admission is
       * unknown / still being reconciled" rather than "it failed".
       */
      readonly kind: "ambiguous";
      readonly error: V2SafeError;
    }
  | {
      /**
       * Refused BEFORE dispatch: the admission registry is at capacity.
       *
       * This is neither a network nor a server failure, and the prompt was
       * never sent. It clears as in-flight prompts settle, so presenting it as
       * a terminal failure would be untruthful.
       */
      readonly kind: "capacity-backpressure";
      readonly error: V2SafeError;
      readonly capacity: V2PromptCapacitySnapshot;
    }
  | { readonly kind: "disposed" };

/**
 * The prompt admission registry lives in `sync/promptsInFlight.ts`. Its
 * vocabulary is re-exported here because the controller's public surface is
 * where the app has always found it.
 */
export type { V2PromptAdmissionResult, V2PromptSubmission };

export interface V2ThreadController {
  getState(): V2ThreadState;
  getProjection(): V2LifecycleProjection;
  subscribe(listener: () => void): () => void;
  setDesiredSelection(selection: V2DesiredSelection): void;
  load(): Promise<void>;
  /**
   * Explicit manual recovery: starts a fresh attempt even after the automatic
   * retry budget is spent.
   *
   * The automatic budget limits retries the runtime schedules by itself, not a
   * person asking again. The failed attempt is replaced, never revived.
   * `load()` and `awaitReady()` are incidental and refuse to connect once the
   * budget is exhausted, so neither can spend an attempt on a caller's behalf.
   */
  retry(): Promise<void>;
  awaitReady(): Promise<void>;
  refresh(): Promise<void>;
  /** Reconciles a degraded lifecycle snapshot; bounded and safe to call twice. */
  reconcileLifecycle(): Promise<void>;
  resyncAuxiliary(): Promise<void>;
  reconcileStagedRevert(): Promise<void>;
  reconcilePendingPrompt(messageId: string): Promise<"admitted" | "absent" | "unresolved">;
  awaitPromptAdmission(messageId: string): Promise<V2PromptAdmissionResult>;
  sendMessage(message: AppendMessage, options?: V2PromptOptions): Promise<V2PromptSubmission>;
  regenerate(selectedAssistantParentId: string | null): Promise<void>;
  /** Composer Stop: stops the safely identified active execution only. */
  stopComposer(): Promise<void>;
  /** Cancels only the selected queued prompt's inbox item. */
  cancelQueuedPrompt(promptId: string): Promise<void>;
  /** Explicit session-wide stop request. */
  stopSession(): Promise<void>;
  compact(): Promise<void>;
  replyToPermission(requestId: string, decision: "once" | "always" | "reject"): Promise<void>;
  reconcileAutoApprove(): Promise<number>;
  replyToForm(formId: string, answer: SessionFormReplyInput["answer"]): Promise<void>;
  rejectForm(formId: string): Promise<void>;
  reconcileRuntimeMessageIds(messageIds: readonly string[]): void;
  dispose(): void;
}

/**
 * The local prompt identity and the optimistic record live in
 * `sync/optimistic.ts`. They are re-exported here because the controller's
 * public surface is where the app has always found them, and moving a symbol
 * must not move its import path.
 */
export { attachV2PromptMessageId, createV2MessageId, V2_PROMPT_MESSAGE_ID_KEY };

/**
 * The error the controller's public surface rejects with, carrying the
 * classified failure a view can render.
 *
 * Exported because the typed failure is part of the controller's contract: a
 * caller has to be able to tell a disposed runtime (`safe.kind === "aborted"`)
 * from a timeout or a server failure.
 */
export class V2ControllerError extends Error {
  public readonly safe: V2SafeError;

  public constructor(safe: V2SafeError) {
    super(safe.message);
    this.name = "V2ControllerError";
    this.safe = safe;
  }
}

function safeError(error: unknown, fallback: string): V2SafeError {
  if (error instanceof V2ControllerError) return error.safe;
  if (error instanceof DOMException && error.name === "AbortError") {
    return { kind: "aborted", message: V2_ABORTED_MESSAGE };
  }
  if (error instanceof TypeError) return { kind: "network", message: fallback };
  // The official client throws TAGGED errors for every status the route
  // declares, and it does not put the status on the error - the tag is the
  // only thing that says what happened. Reading `error.status` here read
  // `undefined` for every error the client throws, which is how a 404 and a
  // 409 both became "unknown".
  if (isFormNotFoundError(error) || isPermissionNotFoundError(error))
    return { kind: "not-found", message: fallback };
  if (isUnauthorizedError(error)) return { kind: "incompatible-server", message: fallback };
  if (isFormAlreadySettledError(error)) return { kind: "invalid-response", message: fallback };
  if (error !== null && typeof error === "object") {
    const candidate = error as { readonly status?: unknown; readonly message?: unknown };
    const status = errorStatus(error);
    if (status !== null) {
      return {
        kind: status >= 500 ? "server" : "unknown",
        message: typeof candidate.message === "string" ? candidate.message : fallback,
        status,
      };
    }
    const reason = clientErrorReason(error);
    if (reason !== null) {
      // A transport failure: the request may have reached the server, so this
      // is a NETWORK failure, not a refusal.
      return {
        kind: "network",
        message: typeof candidate.message === "string" ? candidate.message : fallback,
      };
    }
    if (typeof candidate.message === "string")
      return { kind: "network", message: candidate.message };
  }
  return { kind: "unknown", message: fallback };
}

function isDefinitiveFailure(error: unknown): boolean {
  return clientIsDefinitiveFailure(error);
}

function modelChanged(current: V2ModelSelection | null, desired: V2ModelSelection | null): boolean {
  return (
    current?.providerID !== desired?.providerID ||
    current?.modelID !== desired?.modelID ||
    current?.variant !== desired?.variant
  );
}

function agentChanged(current: string | null, desired: string | null): boolean {
  return current !== desired;
}

/**
 * The assistant message an event mutates, or null when it mutates none.
 *
 * Every event that changes the transcript carries the message it belongs to;
 * the event stream has no user-message mutation at all, because a user turn is
 * immutable once admitted.
 *
 * @param event - The event.
 * @returns The assistant message id, or null.
 */
function assistantMessageIdOf(event: V2Event): string | null {
  const data: unknown = event.data;
  if (data === null || typeof data !== "object" || !("assistantMessageID" in data)) return null;
  const messageId = data.assistantMessageID;
  return typeof messageId === "string" ? messageId : null;
}

function inboxRecordFromUser(item: SessionInboxUser): V2InboxRecord {
  return {
    id: item.id,
    sessionId: item.sessionID,
    type: "user",
    delivery: item.delivery,
  };
}

function modelInput(model: V2ModelSelection): {
  readonly id: string;
  readonly providerID: string;
  readonly variant?: string;
} {
  return {
    id: model.modelID,
    providerID: model.providerID,
    ...(model.variant ? { variant: model.variant } : {}),
  };
}

export type V2ThreadControllerConfig = {
  readonly maxReconnectAttempts: number;
  readonly initialReconnectDelayMs: number;
  readonly maxReconnectDelayMs: number;
  /**
   * How long a send waits for the server to admit the prompt.
   *
   * Injectable so a test can prove the DEADLINE without waiting the product's
   * timeout, and so the product's value is one number in one place.
   */
  readonly promptAdmissionTimeoutMs: number;
  /**
   * How long a caller waits for the runtime to become ready.
   *
   * Injectable for the same reason: a bounded wait that can only be observed
   * by waiting it out is a wait nobody will test.
   */
  readonly readyTimeoutMs: number;
  /**
   * How long the event stream may be silent before the attempt reconnects.
   *
   * Injectable so the silence threshold can be observed in a test without
   * holding a stream open for the product's 30 seconds.
   */
  readonly streamIdleTimeoutMs: number;
  /** Bounded authoritative re-reads after a lifecycle transition fault. */
  readonly lifecycleRecoveryAttempts: number;
  /**
   * Turn-silence reconcile backoff ladder (stale-running recovery).
   * Injectable so tests can observe probes without waiting product delays.
   */
  readonly reconcileSilenceDelaysMs: readonly number[];
  /** Delay before the post-cancel activity probe. */
  readonly postCancelProbeDelayMs: number;
  /**
   * The clock the readiness deadline is measured against.
   *
   * A deadline is one absolute instant, and proving that a replacement attempt
   * draws on the budget that is LEFT means observing time passing between
   * attempts. Injectable so a test can spend the budget without waiting it
   * out; the product always reads `Date.now`.
   */
  readonly nowMs: () => number;
};

const DEFAULT_V2_CONTROLLER_CONFIG: V2ThreadControllerConfig = {
  maxReconnectAttempts: OPENCODE_V2_MAX_RECONNECT_ATTEMPTS,
  initialReconnectDelayMs: OPENCODE_V2_INITIAL_RECONNECT_DELAY_MS,
  maxReconnectDelayMs: OPENCODE_V2_MAX_RECONNECT_DELAY_MS,
  promptAdmissionTimeoutMs: OPENCODE_V2_PROMPT_ADMISSION_TIMEOUT_MS,
  readyTimeoutMs: OPENCODE_V2_READY_TIMEOUT_MS,
  streamIdleTimeoutMs: OPENCODE_V2_STREAM_IDLE_TIMEOUT_MS,
  lifecycleRecoveryAttempts: OPENCODE_V2_LIFECYCLE_RECOVERY_ATTEMPTS,
  reconcileSilenceDelaysMs: OPENCODE_V2_RECONCILE_SILENCE_DELAYS_MS,
  postCancelProbeDelayMs: OPENCODE_V2_POST_CANCEL_PROBE_DELAY_MS,
  nowMs: () => Date.now(),
};

/**
 * The facts a lifecycle transition must restore together.
 *
 * The thread state is immutable, so its reference is the restore point; each
 * fact store contributes its own capture.
 */
type LifecycleRestorePoint = {
  readonly thread: V2ThreadState;
  readonly prompts: PromptsInFlightRestorePoint;
  readonly execution: V2ExecutionFactsSnapshot;
  readonly cancellation: V2CancellationFactsSnapshot;
  readonly liveTouchedMessageIds: readonly string[];
};

export type V2ThreadControllerDeps = {
  /** The TBAi conversation this session belongs to (the activity pair's other half). */
  readonly conversationId: string;
  /**
   * Reads the backend-filtered activity for this session. Must resolve
   * `unknown` rather than throw: the check is non-blocking and must never
   * become a load failure.
   */
  readonly fetchActivity: (input: {
    readonly conversationId: string;
    readonly sessionId: string;
    readonly signal: AbortSignal;
  }) => Promise<V2ActivityState>;
  readonly reconcileDirectory?: (input: {
    readonly conversationId: string;
    readonly sessionId: string;
  }) => Promise<{ directory: string | null }>;
  readonly onDirectoryChanged?: (newDirectory: string) => void;
  /**
   * Lifecycle fact stores, injectable so a fault can be reproduced in a test.
   *
   * Production passes none and the controller creates its own. A test passes a
   * store that throws on one method, which is the only way to prove that a
   * failing cross-fact transition rolls back instead of publishing half of
   * itself.
   */
  readonly lifecycleStores?: {
    readonly prompts?: PromptsInFlight;
    readonly execution?: V2ExecutionFactsStore;
    readonly cancellation?: V2CancellationFactsStore;
  };
};

/** Creates the single native OpenCode V2 session controller. */
export function createV2ThreadController(
  client: OpenCodeV2Client,
  config?: Partial<V2ThreadControllerConfig>,
  deps?: V2ThreadControllerDeps,
): V2ThreadController {
  const cfg: V2ThreadControllerConfig = { ...DEFAULT_V2_CONTROLLER_CONFIG, ...config };
  let state = createInitialV2ThreadState(client.sessionId, client.directory);
  const prompts = deps?.lifecycleStores?.prompts ?? createPromptsInFlight();
  const executionFacts =
    deps?.lifecycleStores?.execution ?? createExecutionFactsStore(client.sessionId);
  const cancellationFacts = deps?.lifecycleStores?.cancellation ?? createCancellationFactsStore();
  let health: V2LifecycleHealth = {
    degraded: false,
    reason: null,
    recoveryAttempts: 0,
    recovering: false,
  };
  /**
   * Depth of the open lifecycle transition, if any.
   *
   * Mutations inside a transition are applied to the stores but NOT published:
   * the boundary publishes exactly one snapshot after every fact has committed.
   * That is what makes a cross-fact event atomic to a subscriber.
   */
  let transitionDepth = 0;
  let transitionPublicationRequested = false;
  let transitionPostCommit: Array<() => void> = [];
  let lifecycleReconciliation: Promise<void> | null = null;
  let projection: V2LifecycleProjection = projectLifecycle({
    thread: state,
    prompts: prompts.getSnapshot(),
    execution: executionFacts.getSnapshot(),
    cancellation: cancellationFacts.getSnapshot(),
    health,
  });
  /**
   * The attempt that may currently commit, and the only one whose readiness
   * anyone waits on.
   *
   * `null` means there is no live attempt: it was superseded, retired for a
   * reconnect, or disposed. Every continuation captures the attempt it started
   * for and calls `isLive` before it commits anything — state, readiness, a
   * load slot or the retry budget.
   */
  let currentAttempt: Attempt | null = null;
  /** Monotonic, so two attempts are never confused even after a retire. */
  let nextAttemptId = 0;
  /** Outlives every attempt; aborted only by `dispose`. */
  const lifecycle = new AbortController();
  let disposed = false;
  let selectionGeneration = 0;
  let resyncInFlight = false;
  /**
   * Stale-running reconciliation state (missed terminal SSE recovery).
   * `lastTurnEventAt` drives the silence timer; `authoritativeInFlight`
   * serializes probe/aux/history reads so two triggers share one read.
   */
  let lastTurnEventAt = 0;
  let silenceTimer: ReturnType<typeof setTimeout> | null = null;
  let silenceBackoffIndex = 0;
  let reconcileInFlight: Promise<void> | null = null;
  let authoritativeInFlight: Promise<unknown> | null = null;
  const postCancelTimers = new Set<ReturnType<typeof setTimeout>>();
  /**
   * Message ids a live event has changed since the current history read began.
   *
   * A history read pages over time, so the transcript moves while it runs. The
   * ids here tell the commit which of the snapshot's own messages a live event
   * has already superseded.
   */
  const liveTouchedMessageIds = new Set<string>();
  const listeners = new Set<() => void>();
  const activePromptReconciliations = new Set<string>();
  let nextCancellationIntentId = 0;
  let nextDispatchId = 0;
  /**
   * The retention policy, applied per collection.
   *
   * The collections split into two classes, and the split IS the policy (D16):
   *
   * - a **settled** entry records a decision that already happened. It is
   *   consulted for one question - "has this been answered?" - and the server
   *   can answer that too, so the entry is evictable.
   * - an **in-flight** entry records an operation that is still running. It is
   *   **protected**: evicting it would let a second operation start for the
   *   same id, which is exactly the defect M6 was.
   *
   * Each collection keeps its OWN instance, because each has its own lifecycle
   * and its own id namespace. The shared thing is the POLICY - the cap, the
   * TTL and the eviction rules - not the storage.
   */

  /**
   * The permission request ids that have been answered.
   *
   * Settled: it records a decision, so it is evictable. It exists so a
   * re-hydrated permission list does not re-show a request this client already
   * answered - and the server's own list is the authority if the entry is
   * gone.
   */
  const answeredPermissions = new RetentionSet<string>();
  /**
   * The permission request ids the Auto shield has already answered.
   *
   * A one-shot guard: "one attempt per request id".
   *
   * It is SETTLED in the "a decision already happened" sense - the reply has
   * been sent - but it is **PROTECTED** while the request is still pending,
   * and the protection is released when the request leaves the pending set.
   *
   * The protection is not optional, and it is not the same as
   * `answeredPermissions`'s case. `answeredPermissions` answers "has this been
   * answered?", a question the SERVER can also answer, so evicting it is
   * harmless. This one answers "has the Auto shield already tried this id?",
   * and nothing server-side can answer it - the shield is a client-side
   * policy. So an evicted entry would let a REDELIVERED `permission.asked`
   * send a SECOND auto-approval for the same id.
   *
   * That preserves the guard's meaning without the collection growing for the
   * life of the session.
   */
  const autoApproveAttempted = new RetentionSet<string>();
  /**
   * The form ids that have been answered or cancelled.
   *
   * Settled, like `answeredPermissions`: it exists so a re-hydrated form list
   * does not re-show a form this client already answered.
   */
  const formReplies = new RetentionSet<string>();
  /**
   * The permission request ids an answer is in flight for.
   *
   * A CLAIM, not a record of success: the id is held from the moment the
   * transport call starts until it succeeds or fails definitively. A second
   * answer to the same request while this one is in flight is suppressed (M6).
   * In flight, so PROTECTED.
   */
  const pendingPermissionReplies = new RetentionSet<string>();
  /**
   * The form ids an answer is in flight for. The same claim as
   * `pendingPermissionReplies`, and the same protection.
   */
  const pendingFormReplies = new RetentionSet<string>();
  /**
   * Whether a cancel is still owed for the current run.
   *
   * The `idle`, `error` and `reverting` states have no run to cancel, so they
   * carry no flag; every other state does.
   *
   * @param execution - The execution state to read.
   * @returns True when a cancel was requested and has not been honoured.
   */
  // (legacy cancelPending removed; cancellation is owned by CancellationFactsStore)

  /**
   * Reports that the hydration buffer overflowed and events were lost.
   *
   * The loss is real, so it is reported three ways, and none of them is
   * "the transcript is fine":
   *
   * 1. a **warning**, so the log shows the transcript is incomplete;
   * 2. a **diagnostic count** in the domain state, so the state itself can
   *    say that some events were lost.
   *
   * Readiness is NOT failed here: the reconciliation path owns that decision
   * (it commits the transcript and fails readiness when it detects the loss).
   * The events themselves are gone; nothing here pretends otherwise.
   *
   * @param dropped - How many events were dropped.
   * @param retained - How many the buffer still holds.
   */
  function reportBufferOverflow(dropped: number, retained: number): void {
    // The ANNOUNCEMENT. The count reaches the domain state from the
    // reconciliation path, which owns the final number - the pipeline reports
    // the cumulative loss as it grows, and the reconciliation is where the
    // loss is final. Dispatching here as well would set the count twice, from
    // two places, and the state would depend on which ran last.
    logger.warn("opencode", "runtime.event_buffer_overflow", {
      dropped,
      retained,
    });
    const live = currentAttempt;
    if (!live || live.retired) return;
    // The attempt's readiness is NOT failed here. The reconciliation path
    // owns that decision: it is the point where the transcript is committed,
    // and it is the only place that can say "this transcript is short by N
    // events, so it is not a reconciliation". Failing the readiness here as
    // well would be a second mechanism for one fact, and two mechanisms can
    // disagree about whether the transcript is complete.
  }

  /**
   * What the event pipeline needs from this controller.
   *
   * The pipeline owns the stream's lifecycle and nothing else, so the domain
   * actions it reports, the reducer it feeds and the connection it asks for
   * all arrive through here.
   */
  const pipelineHost: EventPipelineHost = {
    get isDisposed(): boolean {
      return disposed;
    },
    config: cfg,
    dispatch,
    applyEvent,
    startConnection,
    isLive,
    ownsRuntime,
    retireAttempt,
    reportBufferOverflow,
    failReady: (failed, error) => failed.fail(new V2ControllerError(error)),
    toSafeError: safeError,
  };
  const pipeline = createEventPipeline(pipelineHost);
  const history = createSessionMessageLoader({ dispatch });

  /**
   * Whether an attempt is the runtime's current attempt.
   *
   * Ownership only, and deliberately weaker than `isLive`: a just-failed
   * attempt may no longer commit, but the runtime is still its responsibility
   * until a replacement is started, so the retry scheduler must still be able
   * to act on it. A superseded attempt fails this check (M2).
   *
   * @param candidate - The attempt in question.
   * @returns True when it is still the current attempt.
   */
  function ownsRuntime(candidate: Attempt): boolean {
    return !disposed && currentAttempt === candidate;
  }

  /**
   * Whether an attempt may still commit anything.
   *
   * This is the single identity check every asynchronous continuation makes.
   * It is deliberately about the ATTEMPT, not the generation: an attempt that
   * was superseded must stop committing even while its own generation object
   * is still around, and a newer attempt that has not connected yet has no
   * generation at all. A terminally failed attempt is `retired` too, so it
   * stops committing the moment it fails.
   *
   * @param candidate - The attempt a continuation started for.
   * @returns True when it may still commit.
   */
  function isLive(candidate: Attempt): boolean {
    return ownsRuntime(candidate) && !candidate.retired;
  }

  /**
   * Mints the next attempt and supersedes the previous one.
   *
   * Supersession happens here, synchronously, before anything else in the new
   * attempt runs: from the moment this returns, the old attempt's loops,
   * hydration and failure handlers all observe `retired` and stop.
   *
   * @returns The new attempt.
   */
  function beginAttempt(): Attempt {
    retireAttempt(currentAttempt);
    // A reconnect is a fresh observation window: drop the previous attempt's
    // live activity so indicators clear until the new attempt refreshes them.
    if (deps?.conversationId) {
      useConversationActivityStore.getState().clear(deps.conversationId);
    }
    // The attempt boundary drops the previous attempt's held events. They
    // belong to ITS read: it never committed a snapshot, and this attempt
    // reads its own. Replaying them onto this attempt's snapshot would show
    // text the server may have discarded with the attempt that died - or, for
    // an attempt that failed after a read had started, double the text this
    // attempt's own snapshot carries.
    //
    // This is the ONE place the buffer is cleared for a dead attempt, so the
    // guard on it is a single site rather than two that no test can tell
    // apart.
    pipeline.clearBuffer();
    nextAttemptId += 1;
    const started = createAttempt(nextAttemptId, lifecycle.signal, cfg.streamIdleTimeoutMs);
    currentAttempt = started;
    // A reconnect is a fresh observation window: the turn-silence ladder (and
    // the wake-trigger age check) restart from zero rather than inheriting the
    // previous attempt's backoff.
    noteTurnEvent();
    return started;
  }

  /**
   * Tears one attempt down without touching any other.
   *
   * Closes that attempt's stream, aborts its signals, drops its readiness and
   * clears its own load slot. A newer attempt's promise and stream are not
   * reachable from here (M2).
   *
   * @param candidate - The attempt to retire, or `null`.
   */
  function retireAttempt(candidate: Attempt | null): void {
    if (!candidate) return;
    if (currentAttempt === candidate) currentAttempt = null;
    const generation = candidate.generation;
    candidate.retire();
    candidate.setLoad(null);
    // The attempt is already being abandoned, so a cancellation failure has no
    // recoverable outcome; it must not surface as an unhandled rejection.
    if (generation) void generation.events.close().catch(() => undefined);
  }

  function recomputeProjection(): void {
    projection = projectLifecycle({
      thread: state,
      prompts: prompts.getSnapshot(),
      execution: executionFacts.getSnapshot(),
      cancellation: cancellationFacts.getSnapshot(),
      health,
    });
  }

  /** The one place a subscriber is told the snapshot changed. */
  function notifySubscribers(): void {
    recomputeProjection();
    for (const listener of listeners) listener();
  }

  /**
   * Publishes the current facts.
   *
   * Inside a lifecycle transition this only records the request: a subscriber
   * must never observe the moment when the thread state has moved but the
   * admission registry has not (or the reverse). The transition publishes once,
   * after every fact committed.
   */
  function publish(): void {
    if (disposed) return;
    if (transitionDepth > 0) {
      transitionPublicationRequested = true;
      return;
    }
    notifySubscribers();
  }

  function captureLifecycleRestorePoint(): LifecycleRestorePoint {
    return {
      thread: state,
      prompts: prompts.captureRestorePoint(),
      execution: executionFacts.getSnapshot(),
      cancellation: cancellationFacts.getSnapshot(),
      liveTouchedMessageIds: [...liveTouchedMessageIds],
    };
  }

  function restoreLifecycleRestorePoint(point: LifecycleRestorePoint): void {
    state = point.thread;
    prompts.restoreRestorePoint(point.prompts);
    executionFacts.replace(point.execution);
    cancellationFacts.restore(point.cancellation);
    liveTouchedMessageIds.clear();
    for (const messageId of point.liveTouchedMessageIds) liveTouchedMessageIds.add(messageId);
  }

  function markLifecycleDegraded(label: string, error: unknown): void {
    // Preserve the attempt counter: a fault raised BY a reconciliation attempt
    // must not reset the budget it is spending, or bounded recovery would spin
    // forever while reporting `recoveryAttempts: 0`.
    health = {
      degraded: true,
      reason: error instanceof Error ? error.name : typeof error,
      recoveryAttempts: health.recoveryAttempts,
      recovering: false,
    };
    logger.error("opencode", "runtime.lifecycle_transition_failed", {
      transition: label,
      errorType: health.reason,
    });
  }

  /**
   * Runs one cross-fact mutation as a single publication.
   *
   * `mutate` MUST be synchronous: the boundary cannot hold a transaction open
   * across an await without letting an unrelated event join it.
   *
   * A fault restores every store to the captured point, marks the lifecycle
   * degraded, publishes that truth (never the half-applied mutation) and
   * schedules bounded reconciliation. Mutations are refused while degraded, so
   * no second event compounds a snapshot this client could not account for.
   */
  function runLifecycleTransition(
    label: string,
    mutate: () => void,
    options: { readonly allowWhileDegraded?: boolean } = {},
  ): "committed" | "blocked" | "failed" {
    if (transitionDepth > 0) {
      mutate();
      return "committed";
    }
    if (health.degraded && options.allowWhileDegraded !== true) {
      logger.warn("opencode", "runtime.lifecycle_mutation_blocked", {
        transition: label,
        recoveryAttempts: health.recoveryAttempts,
      });
      return "blocked";
    }
    const restorePointRef: { current: LifecycleRestorePoint | null } = { current: null };
    transitionDepth = 1;
    transitionPublicationRequested = false;
    transitionPostCommit = [];
    prompts.beginNotificationDeferral();
    try {
      restorePointRef.current = captureLifecycleRestorePoint();
      mutate();
      prompts.flushNotificationDeferral();
      transitionDepth = 0;
      const shouldPublish = transitionPublicationRequested;
      transitionPublicationRequested = false;
      const postCommit = transitionPostCommit;
      transitionPostCommit = [];
      if (shouldPublish && !disposed) notifySubscribers();
      for (const action of postCommit) {
        if (disposed) break;
        try {
          action();
        } catch (error) {
          logger.warn("opencode", "runtime.lifecycle_post_commit_failed", {
            transition: label,
            errorType: error instanceof Error ? error.name : typeof error,
          });
        }
      }
      return "committed";
    } catch (error) {
      prompts.discardNotificationDeferral();
      transitionDepth = 0;
      transitionPublicationRequested = false;
      transitionPostCommit = [];
      // A failure in CAPTURE means nothing was mutated yet, so there is nothing
      // to restore - and the runtime is still degraded, because it could not
      // prove the facts before changing them.
      if (restorePointRef.current !== null) restoreLifecycleRestorePoint(restorePointRef.current);
      markLifecycleDegraded(label, error);
      if (!disposed) notifySubscribers();
      // Reconcile outside the failed transition, never inside it.
      void Promise.resolve().then(() => reconcileLifecycle());
      return "failed";
    }
  }

  /** Queues a side effect that must run only after the transition committed. */
  function afterCommit(action: () => void): void {
    if (transitionDepth > 0) {
      transitionPostCommit.push(action);
      return;
    }
    action();
  }

  // notify() removed; use publish() for consistent snapshot publication.

  /**
   * The generation the runtime is talking to right now.
   *
   * Every use reads the LIVE generation, exactly as the closure variable it
   * replaced did: a reconnect that lands between two awaits is seen by the
   * second read, not frozen out by the first.
   */
  function requireGeneration(): OpenCodeV2Generation {
    const generation = currentAttempt?.generation ?? null;
    if (!generation)
      throw new V2ControllerError({
        kind: "not-found",
        message: "OpenCode V2 generation is unavailable",
      });
    return generation;
  }

  function dispatch(action: V2ThreadAction): void {
    if (disposed) return;
    const next = reduceV2ThreadState(state, action);
    if (next === state) return;
    state = next;
    publish();
  }

  /**
   * Opens a history-read scope and records the transcript as it stands.
   *
   * The returned ids are the merge's `held` set: a held message the snapshot no
   * longer contains was deleted server-side. An optimistic prompt is excluded —
   * the server has not admitted it yet, so its absence from the snapshot says
   * nothing.
   *
   * @returns The message ids the client holds at the start of the read.
   */
  function beginHistoryReadScope(): readonly string[] {
    liveTouchedMessageIds.clear();
    return state.messageOrder.filter(
      (messageId) => !state.optimisticMessageIds.includes(messageId),
    );
  }

  /**
   * Closes a history-read scope into the merge the commit reconciles against.
   *
   * @param held - The ids `beginHistoryReadScope` returned.
   * @returns The merge.
   */
  function historyMerge(held: readonly string[]): V2HistoryMerge {
    return { held, touched: [...liveTouchedMessageIds] };
  }

  /**
   * Notes that a live event changed this message while a history read was open.
   *
   * Only APPLIED events count. A held event has not reached the transcript yet:
   * the commit takes the snapshot's copy and the replay re-applies the event to
   * it, but only where the snapshot does not already speak for that part - so
   * `touched` must mean "the client's own copy is the newer one", which a held
   * delta does not establish.
   *
   * @param event - The event being applied.
   */
  function noteLiveMutation(event: V2Event): void {
    const assistantMessageId = assistantMessageIdOf(event);
    if (assistantMessageId !== null) liveTouchedMessageIds.add(assistantMessageId);
  }

  /**
   * Bridge OpenCode's compaction lifecycle into the compaction state machine.
   *
   * FOUND DURING CONFORMANCE. The reducer has handled `compaction_running`,
   * `compaction_settled` and `compaction_failed` since the V2 client landed, and
   * OpenCode publishes all three events - but nothing dispatched them. The only
   * producer was `compaction_admitted`, fired when `/compact` was submitted, so
   * the state went `admitted -> admitted` and never left it: a running
   * compaction was invisible, and a completed one was invisible too.
   *
   * That is why the context meter could not implement OpenChamber's post-
   * compaction rule. The meter needs to know a compaction FINISHED, and the
   * signal existed on the wire but was dropped at the boundary.
   *
   * `ended` with no error is the success signal, matching OpenChamber's
   * `status === 'completed' && !error`. The `delta` events that stream the
   * summary text are deliberately not consumed: the meter does not render a
   * progress figure, and reading them would mean projecting a summarization
   * TBAi does not own.
   */
  function applyCompactionLifecycleEvent(event: V2Event): void {
    switch (event.type) {
      case "session.compaction.started":
        dispatch({ type: "compaction_running" });
        return;
      case "session.compaction.ended":
        dispatch({ type: "compaction_settled" });
        return;
      case "session.compaction.failed":
        dispatch({ type: "compaction_failed", error: mapEventError(event.data.error) });
        return;
      default:
    }
  }

  function upgradeAndDispatchQueuedCancelIntents(promptId: string, inboxId: string): void {
    for (const intent of Object.values(cancellationFacts.getSnapshot().intentsById)) {
      if (intent.operation !== "cancel-queued-prompt") continue;
      if (intent.target.kind !== "queued-prompt") continue;
      if (intent.target.promptId !== promptId) continue;
      cancellationFacts.upgradeTarget(intent.intentId, {
        ...intent.target,
        inboxId,
      });
      const current = cancellationFacts.getIntent(intent.intentId);
      if (!current) continue;
      if (
        current.state === "requested" ||
        current.state === "target-resolved" ||
        current.state === "unknown"
      ) {
        void dispatchQueuedPromptCancellation(intent.intentId);
      }
    }
  }

  function applyAdmissionEvent(event: V2Event): void {
    if (event.type !== "session.inbox.enqueued" || event.data.item.type !== "user") return;
    const item = event.data.item;
    const record: V2InboxRecord = {
      id: event.data.inboxID,
      sessionId: event.data.sessionID,
      type: "user",
      delivery: item.delivery,
    };
    dispatch({ type: "inbox_recorded", record });

    // Exact inbox-event correlation only:
    // 1) direct equality between event inbox ID and local prompt ID, or
    // 2) already-established prompt HTTP request-to-inbox correlation for same
    //    operation/prompt with that inbox ID.
    // Never correlate by text/order/adjacency/active-send/only-pending.
    const direct = prompts.get(event.data.inboxID);
    if (direct) {
      prompts.enrich(direct.promptId, {
        sessionId: client.sessionId,
        promptId: direct.promptId,
        source: "inbox-event",
        serverEventId: event.id,
        inboxId: event.data.inboxID,
        delivery: item.delivery,
        exactCorrelation: true,
      });
      prompts.settleVerdict(direct.promptId, "admitted", {
        sessionId: client.sessionId,
        promptId: direct.promptId,
        source: "inbox-event",
        serverEventId: event.id,
        inboxId: event.data.inboxID,
        delivery: item.delivery,
        exactCorrelation: true,
      });
      afterCommit(() => upgradeAndDispatchQueuedCancelIntents(direct.promptId, event.data.inboxID));
      return;
    }

    // Established request correlation is recorded on the prompt record by HTTP
    // response handling; enrich/settle only records that already proved it.
    for (const candidate of prompts.getSnapshot().records) {
      if (candidate.sessionId !== client.sessionId) continue;
      if (candidate.inboxId.value === event.data.inboxID) {
        prompts.enrich(candidate.promptId, {
          sessionId: client.sessionId,
          promptId: candidate.promptId,
          source: "inbox-event",
          serverEventId: event.id,
          inboxId: event.data.inboxID,
          delivery: item.delivery,
          establishedRequestCorrelation: true,
        });
        prompts.settleVerdict(candidate.promptId, "admitted", {
          sessionId: client.sessionId,
          promptId: candidate.promptId,
          source: "inbox-event",
          serverEventId: event.id,
          inboxId: event.data.inboxID,
          delivery: item.delivery,
          establishedRequestCorrelation: true,
        });
        afterCommit(() =>
          upgradeAndDispatchQueuedCancelIntents(candidate.promptId, event.data.inboxID),
        );
        return;
      }
    }
  }

  /**
   * Arms the Auto shield for a permission request the moment it arrives.
   *
   * `reconcileAutoApprove` answers requests that were *already* pending when the
   * shield was switched on; this answers the ones that arrive while it is
   * already on. It lives here, beside `dispatch`/`applyEvent`, because answering
   * is an async transport call and `v2Events.ts` is a pure reducer.
   *
   * Deliberately NOT awaited: the event loop must never block on a permission
   * round-trip. Unlike the drain, this also covers requests with no linked tool
   * card — those render only in the fallback panel, so a user may have no other
   * way to answer them.
   *
   * **FAILS CLOSED.** The policy is read live on every event, never captured, so
   * switching the shield off stops arming at once and an unknown or unreadable
   * policy does not arm at all. The request's own action is passed to the policy
   * so an action that needs no approval (`question`) is answered even with the
   * shield off; an unknown or malformed action falls back to the shield.
   * Nothing here throws: an automatic acceptance must never break the event
   * stream or escape as an unhandled rejection.
   */
  function applyAutoApproveEvent(event: V2Event): void {
    if (event.type !== "permission.asked") return;
    if (disposed) return;
    // Duplicate suppression: already attempted (in-flight) OR already settled.
    if (autoApproveAttempted.has(event.data.id)) return;
    if (answeredPermissions.has(event.data.id)) return;
    let eligible = false;
    try {
      // The one place the boolean policy cache meets the policy module's own
      // vocabulary; the decision itself belongs to `shouldAutoApprove`, which
      // reads the action as well as the shield.
      eligible = shouldAutoApprove(
        getAutoPolicy(client.sessionId) ? AUTO : MANUAL,
        event.data.action,
      );
    } catch (error) {
      logger.warn("opencode", "runtime.auto_approve_policy_unreadable", {
        errorType: error instanceof Error ? error.name : typeof error,
      });
      return;
    }
    if (!eligible) return;
    // Claimed before the send, and PROTECTED while it matters.
    //
    // The protection is what makes "one attempt per request id" true. This
    // collection is SETTLED in the "a decision already happened" sense - the
    // reply has been sent - but it is NOT evictable, because the question it
    // answers ("has the Auto shield already tried this id?") is one the
    // SERVER cannot be asked: the shield is a client-side policy, and nothing
    // server-side says this client already tried this id.
    //
    // So an entry that is evicted would let a REDELIVERED `permission.asked`
    // pass the check and send a SECOND auto-approval for the same id. The
    // guard is released when the request leaves the pending set (the
    // `permission.replied` handler), which is when the server has answered it
    // and a redelivery can no longer be answered twice.
    autoApproveAttempted.add(event.data.id, Date.now());
    autoApproveAttempted.protect(event.data.id);
    void replyToPermission(event.data.id, AUTO_RESPONSE)
      .then(() => {
        // Definitive success: release in-flight protection. The entry stays as a
        // settled record (TTL-bounded) for duplicate suppression via
        // answeredPermissions.
        autoApproveAttempted.release(event.data.id);
      })
      .catch((error: unknown) => {
        if (disposed) return;
        // Definitive failure (already settled / not found): release protection.
        // Ambiguous (network): keep protected — the request may still be pending.
        if (isAlreadySettled(error) || isPermissionNotFoundError(error)) {
          autoApproveAttempted.release(event.data.id);
        }
        logger.warn("opencode", "runtime.auto_approve_reply_failed", {
          errorType: error instanceof Error ? error.name : typeof error,
        });
      });
  }

  function applyExecutionEvidence(event: V2Event): void {
    const evidence = {
      serverEventId: event.id,
      durableAggregateId: "durable" in event && event.durable ? event.durable.aggregateID : null,
      durableSeq: "durable" in event && event.durable ? event.durable.seq : null,
      durableVersion: "durable" in event && event.durable ? (event.durable.version ?? null) : null,
    };
    switch (event.type) {
      case "session.execution.started":
        executionFacts.markSessionActive(evidence);
        executionFacts.setActiveExecution({
          phase: "executing",
          binding: { kind: "unbound" },
          evidence,
        });
        break;
      case "session.status":
        if (event.data.status.type === "busy") {
          executionFacts.markSessionActive(evidence);
          if (!executionFacts.getSnapshot().activeExecution) {
            executionFacts.setActiveExecution({
              phase: "executing",
              binding: { kind: "unbound" },
              evidence,
            });
          }
        } else if (event.data.status.type === "idle") {
          executionFacts.markSessionIdle(evidence);
        }
        break;
      case "session.idle":
        executionFacts.markSessionIdle(evidence);
        break;
      case "session.execution.succeeded":
        executionFacts.recordOutcome({
          outcome: "succeeded",
          attribution: "unattributed",
          binding: { kind: "unbound" },
          evidence,
        });
        executionFacts.markSessionIdle(evidence);
        break;
      case "session.execution.failed":
        executionFacts.recordOutcome({
          outcome: "failed",
          attribution: "unattributed",
          binding: { kind: "unbound" },
          evidence,
        });
        executionFacts.markSessionIdle(evidence);
        break;
      case "session.execution.interrupted":
        executionFacts.recordOutcome({
          outcome: "interrupted",
          attribution: "unattributed",
          binding: { kind: "unbound" },
          evidence,
        });
        executionFacts.markSessionUnknown(evidence);
        break;
      default:
        break;
    }
  }

  function applyCancellationEvidence(event: V2Event): void {
    if (event.type === "session.inbox.cancelled") {
      const evidence = {
        kind: event.type,
        serverEventId: event.id,
        durableAggregateId: "durable" in event && event.durable ? event.durable.aggregateID : null,
        durableSeq: "durable" in event && event.durable ? event.durable.seq : null,
        sessionId: event.data.sessionID,
        inboxId: event.data.inboxID,
        promptId: null,
        assistantMessageId: null,
        at: event.created,
        payload: event.data,
      };
      for (const intent of Object.values(cancellationFacts.getSnapshot().intentsById)) {
        if (intent.operation !== "cancel-queued-prompt") continue;
        if (intent.target.kind !== "queued-prompt") continue;
        if (intent.target.sessionId !== event.data.sessionID) continue;
        if (intent.target.inboxId !== event.data.inboxID) continue;
        cancellationFacts.recordEvidence(intent.intentId, evidence);
      }
    }
    if (event.type === "session.inbox.delivered") {
      // Delivered evidence makes queued-cancel inapplicable/superseded; never
      // treated as successful cancellation.
      for (const intent of Object.values(cancellationFacts.getSnapshot().intentsById)) {
        if (intent.operation !== "cancel-queued-prompt") continue;
        if (intent.target.kind !== "queued-prompt") continue;
        if (intent.target.sessionId !== event.data.sessionID) continue;
        if (intent.target.inboxId !== event.data.inboxID) continue;
        cancellationFacts.resolveNonConfirmed(intent.intentId, "superseded", "inbox-delivered");
      }
    }
  }

  function applyEvent(event: V2Event, eventOrdinal: number): void {
    if (disposed) return;
    if (!isLifecycleEvidenceEligible(state, event)) {
      // The reducer will reject this as evidence (duplicate id, stale durable
      // sequence, another session), so it must not touch a fact store. It is
      // still OBSERVED and, during hydration, BUFFERED: buffering is about the
      // stream's ordering, not about accepting the event's facts.
      dispatch({ type: "v2_event", event, mode: "observe-only" });
      if (isHydrationHeldEvent(event) && (currentAttempt?.hydrating ?? false)) {
        pipeline.buffer(event, eventOrdinal);
      }
      logger.debug("opencode", "runtime.lifecycle_evidence_rejected", {
        eventType: event.type,
      });
      // Delivered (even if ineligible as evidence) proves the stream is
      // alive: reset the turn-silence backoff - but only for THIS session's
      // events, because the stream is server-wide and a busy neighbour must
      // not starve the trigger.
      if (isThisSessionEvent(event)) noteTurnEvent();
      return;
    }
    runLifecycleTransition(`event:${event.type}`, () => {
      dispatch({ type: "v2_event", event, mode: "observe-only" });
      if (isHydrationHeldEvent(event)) {
        // Buffering is a property of the LIVE attempt's hydration. A failed or
        // superseded attempt no longer reports `hydrating`, so a dead hydration
        // cannot strand the transcript by buffering every later delta (M4).
        if (currentAttempt?.hydrating ?? false) {
          pipeline.buffer(event, eventOrdinal);
          return;
        }
        noteLiveMutation(event);
        dispatch({ type: "v2_event", event, mode: "observe-and-apply" });
        // Assistant activity implies active execution evidence for UI/transcript.
        if (executionFacts.getSnapshot().activity !== "active") {
          executionFacts.markSessionActive({
            serverEventId: event.id,
            durableAggregateId:
              "durable" in event && event.durable ? event.durable.aggregateID : null,
            durableSeq: "durable" in event && event.durable ? event.durable.seq : null,
            durableVersion:
              "durable" in event && event.durable ? (event.durable.version ?? null) : null,
          });
        }
        return;
      }
      dispatch({ type: "v2_event", event, mode: "observe-and-apply" });
      applyAdmissionEvent(event);
      applyExecutionEvidence(event);
      applyCancellationEvidence(event);
      applyAutoApproveEvent(event);
      applyCompactionLifecycleEvent(event);
      applySettlementEvent(event);
      applySessionMovedEvent(event);
    });
    // After application: projection now reflects this event, so the
    // silence timer arms against fresh active-work state. Another session's
    // event is not this session's turn activity.
    if (isThisSessionEvent(event)) noteTurnEvent();
  }

  let moveReconcileInFlight = false;

  async function handleSessionMoved(event: V2Event): Promise<void> {
    if (event.type !== "session.moved") return;
    if (event.data?.sessionID !== client.sessionId) return;
    if (disposed) return;

    if (moveReconcileInFlight) return;
    moveReconcileInFlight = true;

    try {
      let authoritativeDir: string | null = null;
      if (deps?.reconcileDirectory) {
        const res = await deps.reconcileDirectory({
          conversationId: deps.conversationId,
          sessionId: client.sessionId,
        });
        authoritativeDir = res.directory;
      } else if (deps?.conversationId) {
        const res = await reconcileOpenCodeSessionDirectory(deps.conversationId);
        authoritativeDir = res.directory;
      } else {
        const session = await currentAttempt?.generation?.operations.sessionGet({
          sessionID: client.sessionId,
        });
        authoritativeDir = session?.location?.directory ?? event.data?.location?.directory ?? null;
      }

      if (disposed) return;
      if (authoritativeDir) {
        deps?.onDirectoryChanged?.(authoritativeDir);
      }

      void startConnection().catch(() => undefined);
    } catch (err) {
      logger.warn("opencode", "opencode.session_move_reconcile_failed", {
        sessionId: client.sessionId,
        conversationId: deps?.conversationId,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      moveReconcileInFlight = false;
    }
  }

  function applySessionMovedEvent(event: V2Event): void {
    if (event.type !== "session.moved") return;
    if (event.data?.sessionID !== client.sessionId) return;
    void handleSessionMoved(event);
  }

  /**
   * Invalidates an in-flight answer when the server settles the request itself.
   *
   * A `permission.replied` or a `form.replied`/`form.cancelled` event means the
   * server has already answered. An answer this client is still awaiting is
   * then a SECOND answer to a settled request - and the server refuses it with
   * an error that looks like a failure of the reader's action. The claim is
   * dropped, so the in-flight call settles as "already answered" rather than
   * as a failure (M6).
   */
  function applySettlementEvent(event: V2Event): void {
    switch (event.type) {
      case "permission.replied":
        pendingPermissionReplies.release(event.data.requestID);
        pendingPermissionReplies.delete(event.data.requestID);
        answeredPermissions.add(event.data.requestID, Date.now());
        // The request is settled, so the Auto shield's one-shot guard has done
        // its job. Releasing its PROTECTION here is what lets the collection be
        // swept instead of growing for the life of the session - and the guard
        // cannot fire again, because the request is no longer pending and the
        // server has answered it.
        //
        // The ENTRY is kept, not deleted: it is what a redelivered
        // `permission.asked` is checked against, and deleting it would let a
        // redelivery answer a request the server has already settled.
        autoApproveAttempted.release(event.data.requestID);
        return;
      case "form.replied":
      case "form.cancelled":
        pendingFormReplies.release(event.data.id);
        pendingFormReplies.delete(event.data.id);
        formReplies.add(event.data.id, Date.now());
        return;
      default:
    }
  }

  /**
   * The three append-only pending sets, with the ids the client held when each
   * read started.
   */
  type V2AuxiliarySnapshot = {
    readonly held: {
      readonly inbox: readonly string[];
      readonly permissions: readonly string[];
      readonly forms: readonly string[];
    };
    /** The server's answer per kind. `null` means that read FAILED. */
    readonly inbox: readonly V2InboxRecord[] | null;
    readonly permissions: readonly PermissionRequest[] | null;
    readonly forms: readonly FormInfo[] | null;
  };

  /**
   * Fetches the pending sets that only the load-time snapshot and the live
   * events otherwise know about: inbox records, permission requests, forms.
   *
   * The ids each list held are captured BEFORE the fetches. An entry created
   * while a read is in flight is therefore absent from `held`, and a snapshot
   * that has not caught up with it cannot delete it.
   *
   * Each list degrades INDEPENDENTLY to `null` rather than failing the batch: a
   * permissions endpoint that is briefly unavailable must not also cost the
   * reader their forms, and must not be reported as "no pending permissions".
   * A failed read leaves the entries already held in place; only availability
   * moves.
   */
  async function loadAuxiliary(
    currentGeneration: OpenCodeV2Generation,
  ): Promise<V2AuxiliarySnapshot> {
    const held: V2AuxiliarySnapshot["held"] = {
      inbox: Object.keys(state.inboxById),
      permissions: state.permissions.map((request) => request.id),
      forms: state.forms.map((form) => form.id),
    };
    const [inbox, permissions, forms] = await Promise.all([
      currentGeneration.operations
        .inboxList({ sessionID: client.sessionId })
        .catch((cause: unknown) => {
          logger.warn("opencode", "runtime.auxiliary_hydration_failed", {
            kind: "inbox",
            errorType: cause instanceof Error ? cause.name : typeof cause,
          });
          return null;
        }),
      currentGeneration.operations
        .permissionList({ sessionID: client.sessionId })
        .catch((cause: unknown) => {
          logger.warn("opencode", "runtime.auxiliary_hydration_failed", {
            kind: "permission",
            errorType: cause instanceof Error ? cause.name : typeof cause,
          });
          return null;
        }),
      currentGeneration.operations
        .formList({ sessionID: client.sessionId })
        .catch((cause: unknown) => {
          logger.warn("opencode", "runtime.auxiliary_hydration_failed", {
            kind: "form",
            errorType: cause instanceof Error ? cause.name : typeof cause,
          });
          return null;
        }),
    ]);
    return {
      held,
      inbox:
        inbox === null
          ? null
          : inbox.map((item) =>
              item.type === "user"
                ? inboxRecordFromUser(item)
                : {
                    id: item.id,
                    sessionId: item.sessionID,
                    type: item.type,
                    delivery: item.delivery,
                  },
            ),
      permissions,
      forms,
    };
  }

  /**
   * Applies the retention policy to every long-lived collection.
   *
   * The sweep is cheap (a map walk over bounded collections) and runs at the
   * points where the runtime is already doing periodic work, so nothing needs
   * a timer of its own.
   *
   * When every entry in a collection is protected and the collection is over
   * its cap, the collection cannot honour the cap - and the protection is
   * absolute, so the entries are NOT evicted. The condition is logged, because
   * a protected collection that outgrows its cap is a real state the reader
   * should be able to diagnose.
   */
  function sweepRetention(): void {
    const now = Date.now();
    const collections: readonly (readonly [string, RetentionSet<string>])[] = [
      ["answeredPermissions", answeredPermissions],
      ["autoApproveAttempted", autoApproveAttempted],
      ["formReplies", formReplies],
      ["pendingPermissionReplies", pendingPermissionReplies],
      ["pendingFormReplies", pendingFormReplies],
    ];
    for (const [name, collection] of collections) {
      if (collection.sweep(now) === "protected")
        logger.warn("opencode", "runtime.retention_protected_overflow", {
          collection: name,
          size: collection.size,
          protectedCount: collection.protectedCount,
        });
    }
  }

  /**
   * Publishes an auxiliary snapshot, minus anything already resolved locally.
   *
   * The two filters close a race the event stream does not cover: a reply
   * dispatched moments before this snapshot was taken would otherwise re-add a
   * form or permission the reader has already answered. A locally-resolved
   * record is authoritative — we know it is settled, regardless of what the
   * list still returns.
   */
  function applyAuxiliary(snapshot: V2AuxiliarySnapshot): void {
    // The re-sync is the runtime's periodic heartbeat, so it is where the
    // retention policy runs.
    sweepRetention();
    // Independent sweep trigger for the prompts registry (not tied to settle()).
    if (prompts.sweep(Date.now()) === "protected") {
      logger.warn("opencode", "runtime.retention_protected_overflow", {
        collection: "promptsInFlight",
        size: prompts.size,
        protectedCount: prompts.protectedCount,
      });
    }
    // Dropped-event safety net: release in-flight protection for auto-approve
    // entries whose permission is no longer pending (the server has answered it
    // but the permission.replied event was dropped). Without this, a dropped
    // event leaves the entry protected forever.
    const pendingIds = new Set((snapshot.permissions ?? []).map((request) => request.id));
    for (const id of autoApproveAttempted.ids()) {
      if (pendingPermissionReplies.has(id)) continue;
      if (pendingIds.has(id)) continue;
      autoApproveAttempted.release(id);
    }
    dispatch({
      type: "inbox_hydrated",
      records: snapshot.inbox,
      held: snapshot.held.inbox,
    });
    dispatch({
      type: "permissions_hydrated",
      requests:
        snapshot.permissions === null
          ? null
          : snapshot.permissions.filter((request) => !answeredPermissions.has(request.id)),
      held: snapshot.held.permissions,
    });
    dispatch({
      type: "forms_hydrated",
      forms:
        snapshot.forms === null ? null : snapshot.forms.filter((form) => !formReplies.has(form.id)),
      held: snapshot.held.forms,
    });
  }

  /**
   * Projects the attempt's first history into the transcript.
   *
   * Returns early — never resolving readiness — as soon as the attempt it was
   * started for stops owning the runtime. The caller decides whether the
   * attempt completed; an early return is not a completion.
   *
   * @param live - The attempt this hydration belongs to.
   */
  async function hydrate(live: Attempt): Promise<void> {
    const currentGeneration = live.generation;
    if (currentGeneration === null)
      throw new V2ControllerError({
        kind: "not-found",
        message: "OpenCode V2 generation is unavailable",
      });
    const serverInfo = await currentGeneration.operations.serverInfo();
    if (!isLive(live)) return;
    dispatch({
      type: "connection_changed",
      connection: { type: "connected", serverVersion: serverInfo.version },
    });
    dispatch({ type: "load_started", reason: "connection" });
    const session = await currentGeneration.operations.sessionGet({ sessionID: client.sessionId });
    if (!isLive(live)) return;
    dispatch({ type: "session_hydrated", session });
    // The read's boundary is sampled HERE, before the history request goes out,
    // and it covers the session read too. An event that arrived while the
    // session was being read is held, and it is replayed only where the
    // snapshot does not already carry its part - so a delta that predates the
    // request is treated exactly like one that arrived during it, rather than
    // being dated later than it arrived.
    const held = beginHistoryReadScope();
    const historyBoundary = pipeline.beginHistoryRead();
    if (session.revert !== undefined) {
      dispatch({ type: "revert_recovery_clearing", userMessageId: session.revert.messageID });
      await currentGeneration.operations.revertClear({ sessionID: client.sessionId });
      const verified = await currentGeneration.operations.sessionGet({
        sessionID: client.sessionId,
      });
      if (verified.revert !== undefined)
        throw new V2ControllerError({
          kind: "recovery-required",
          message: "OpenCode V2 staged revert could not be cleared",
        });
      dispatch({ type: "revert_recovery_cleared" });
    }
    const snapshot = await history.read(currentGeneration, live.signals.connectionSignal);
    if (!isLive(live)) return;
    const committed = history.commit(snapshot, historyMerge(held));
    // The commit took the snapshot's copy of every message no live event
    // touched, so an event held during the read is replayed only where the
    // snapshot does not already carry its part. Replaying a delta into a part
    // the snapshot finished would double its text, and dropping a delta the
    // server never persisted would lose it: `historyReplay.ts` owns the rule.
    //
    // The snapshot is the only copy that can speak for a part here: while the
    // attempt hydrates, EVERY assistant event is held rather than applied, so
    // no message can have been touched by a live event, and the commit kept
    // the snapshot's copy of all of them.
    const covered = coveredTextPartIds(committed);
    for (const entry of pipeline.bufferedEntries()) {
      if (!shouldReplayBuffered(entry, historyBoundary, covered)) continue;
      dispatch({
        type: "v2_event",
        event: entry.event,
        mode: "observe-and-apply",
        // A buffered event was observed LIVE but applied late. Everything else
        // is legitimately applied late; only the durable retry record must not
        // become a live countdown, so that one branch reads this flag.
        replayed: true,
      });
    }
    // The loss the backstop carried, if any. The buffer is about to be
    // cleared, so this is the last moment the number is available.
    const dropped = pipeline.droppedEventCount();
    pipeline.clearBuffer();
    if (dropped > 0) {
      // The transcript is INCOMPLETE. Claiming `load_completed` here would say
      // the runtime reconciled, and it did not: events were lost and they are
      // not recovered.
      //
      // This throw is what fails the attempt's readiness: the overflow report
      // only records the count and warns, leaving the reconciliation decision
      // here. The count is still dispatched because the overflow may have been
      // reported before the attempt existed, and the state must carry the loss
      // either way.
      dispatch({ type: "events_dropped", count: dropped });
      throw new V2ControllerError({
        kind: "network",
        message: `OpenCode V2 lost ${dropped} events during hydration; the transcript was re-read`,
      });
    }
    // The transcript is projected: stop buffering live deltas even though the
    // auxiliary read is still running. This is the attempt's own transition,
    // not a claim that the runtime is ready.
    live.projectionCommitted();
    const auxiliary = await loadAuxiliary(currentGeneration);
    if (!isLive(live)) return;
    applyAuxiliary(auxiliary);
    dispatch({ type: "load_completed" });
    if (health.degraded) void reconcileLifecycle();
    // Deliberately not awaited: hydration is complete and must not wait for a
    // read that only refines a status chip and a notice.
    void checkActivity(live);
  }

  /**
   * Re-fetches the pending sets so a dropped event is repaired without a reload.
   *
   * The pending sets have no counter of their own, so a lost `form.created` or
   * `permission.asked` leaves no trace at all: nothing can detect the gap, and
   * the reader waits for a restart. This is the backstop for precisely that
   * failure, and the reason it is a poll rather than a fix to the stream.
   *
   * Bounded to one in-flight request — a caller arriving while a re-sync is
   * running is a no-op, not a second round of three GETs. Never rejects: this
   * runs from a timer and from a visibility handler, where there is no caller
   * to hand an error to.
   */
  async function resyncAuxiliary(): Promise<void> {
    return serializeAuthoritative(() => resyncAuxiliaryInner());
  }

  async function resyncAuxiliaryInner(): Promise<void> {
    if (disposed) return;
    const live = currentAttempt;
    const currentGeneration = live?.generation ?? null;
    if (!live || currentGeneration === null || resyncInFlight) return;
    resyncInFlight = true;
    try {
      const snapshot = await loadAuxiliary(currentGeneration);
      if (!isLive(live)) return;
      // The pending sets are their own state. Nothing links a permission to a
      // tool PART, so a re-sync does not touch the transcript: reprojecting it
      // here used to rebuild every message on every poll.
      applyAuxiliary(snapshot);
    } catch (error) {
      logger.warn("opencode", "runtime.auxiliary_resync_failed", {
        errorType: error instanceof Error ? error.name : typeof error,
      });
    } finally {
      resyncInFlight = false;
    }
  }

  /**
   * Settles the session's process-local activity after hydration.
   *
   * Started AFTER `load_completed` and the hydration buffer drain, so a retry
   * event buffered during hydration has already been applied and cannot be
   * overwritten by an older activity response. It runs through the same
   * authoritative-read slot as the silence probe, the auxiliary re-sync and the
   * lifecycle reconcile, so no two authoritative reads are ever in flight at
   * once; the revision is captured once the slot is actually granted, because
   * a queued read must not carry a revision from before the wait. Any
   * authoritative event that arrives while the request is in flight bumps it,
   * and the reducer then discards this response as stale.
   *
   * Never awaited and never throws: a slow or failed read only leaves activity
   * `unknown`, and it cannot delay or fail the conversation load.
   *
   * @param live - The attempt whose hydration just completed.
   */
  async function checkActivity(live: Attempt): Promise<void> {
    if (!deps) return;
    const activityDeps = deps;
    await serializeAuthoritative(async () => {
      if (!isLive(live)) return;
      const revision = state.activityRevision;
      try {
        const activity = await activityDeps.fetchActivity({
          conversationId: activityDeps.conversationId,
          sessionId: client.sessionId,
          signal: live.signals.connectionSignal,
        });
        if (!isLive(live)) return;
        dispatch({ type: "activity_resolved", activity, revision });
        // The probe result is reused for the settle decision: activity is
        // already established, so the settle does not probe again. It still
        // re-reads the pending sets itself before declaring the turn over.
        if (activity === "not-running") {
          await settleFromProbe(live, revision, "hydration", true);
        }
      } catch (error) {
        if (!isLive(live)) return;
        logger.warn("opencode", "runtime.activity_check_failed", {
          errorType: error instanceof Error ? error.name : typeof error,
        });
        dispatch({ type: "activity_resolved", activity: "unknown", revision });
      }
    }).catch((cause: unknown) => {
      logger.warn("opencode", "runtime.hydration_settle_failed", {
        errorType: cause instanceof Error ? cause.name : typeof cause,
      });
    });
  }

  /**
   * Serializes authoritative reads (probe, auxiliary resync, lifecycle
   * reconcile) through one slot: a task queued behind another runs after
   * it settles, never concurrently. Rejection resumes the queue.
   */
  function serializeAuthoritative<T>(task: () => Promise<T>): Promise<T> {
    const run = (authoritativeInFlight ?? Promise.resolve()).then(task, task);
    authoritativeInFlight = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function hasPendingUserPrompt(): boolean {
    return state.permissions.length > 0 || state.forms.length > 0;
  }

  /**
   * A prompt whose submission/admission is still being established.
   *
   * Mirrors the projection's `submissionPending` (submitting or reconciling):
   * the turn cannot be declared over while the client is still trying to
   * prove whether its own prompt reached the server. A record with a verdict
   * (admitted, ambiguous, failed) is owned by its own reconciliation and does
   * not hold the settle forever.
   */
  function hasSubmissionPending(): boolean {
    return prompts
      .getSnapshot()
      .records.some((record) => record.phase === "submitting" || record.phase === "reconciling");
  }

  /**
   * Blocking cancellation intents: requested/target-resolved/dispatching
   * (not yet dispatched). `pending-confirmation`/`unknown` intents have
   * already been dispatched — the probe IS their confirmation path, so
   * they must not block settle (settle never clears intents either way).
   */
  function hasBlockingCancellationIntent(): boolean {
    return Object.values(cancellationFacts.getSnapshot().intentsById).some(
      (intent) =>
        intent.state === "requested" ||
        intent.state === "target-resolved" ||
        intent.state === "dispatching",
    );
  }

  function isAssistantMessageIncomplete(messageId: string | null): boolean {
    if (!messageId) return false;
    const message = state.messages[messageId];
    if (!message) return false;
    return message.parts.some((part) => {
      if (part.kind === "text" || part.kind === "reasoning") return part.status === "streaming";
      if (part.kind === "tool") return part.status === "running" || part.status === "pending";
      return false;
    });
  }

  /**
   * History re-read for reconcile: same commit as refresh, minus the
   * load-state churn (`load_started`/`load_completed` are hydration's).
   * Live events during the read are already applied and protected by the
   * touched-merge; buffered replay is a no-op off-hydration but kept for
   * parity with the hydration commit sequence.
   */
  async function reconcileHistory(
    live: Attempt,
    generation: OpenCodeV2Generation,
  ): Promise<boolean> {
    const held = beginHistoryReadScope();
    const boundary = pipeline.beginHistoryRead();
    const snapshot = await history.read(generation, live.signals.connectionSignal);
    if (!isLive(live)) return false;
    const committed = history.commit(snapshot, historyMerge(held));
    const covered = coveredTextPartIds(committed);
    for (const entry of pipeline.bufferedEntries()) {
      if (!shouldReplayBuffered(entry, boundary, covered)) continue;
      dispatch({ type: "v2_event", event: entry.event, mode: "observe-and-apply", replayed: true });
    }
    // The buffer belongs to the read just committed: every replayable entry
    // has been replayed, and holding the rest would replay them again against
    // the NEXT snapshot - the one they are already older than.
    pipeline.clearBuffer();
    return true;
  }

  /**
   * Settle tail shared by probe-driven reconcile and hydration reuse.
   *
   * Guards are re-checked at apply time, the pending sets are re-read from the
   * server, and only then is the turn declared idle or interrupted from the
   * refreshed history. `expectedRevision` is the activity revision after the
   * probe dispatch (hydration's `activity_resolved` does not bump;
   * `activity_probed` does); `historyFresh` skips the history re-read when the
   * caller has just committed one (hydration), never the pending-set read.
   */
  async function settleFromProbe(
    live: Attempt,
    expectedRevision: number,
    reason: string,
    historyFresh: boolean,
  ): Promise<void> {
    const generation = live.generation;
    if (!generation) return;
    if (hasPendingUserPrompt() || hasBlockingCancellationIntent() || hasSubmissionPending()) return;
    // The pending sets are ALWAYS re-read before a settle, even when hydration
    // read them moments ago: a permission or form created after that snapshot
    // carries no counter of its own, so the cached list cannot prove there is
    // nothing pending now - that invisibility is exactly the dropped-event
    // case this reconcile exists for. A resync already running owns those
    // sets; the authoritative slot makes that unreachable, but do not race it.
    if (resyncInFlight) return;
    const auxiliary = await loadAuxiliary(generation).catch(() => null);
    if (!isLive(live)) return;
    if (!auxiliary) return;
    applyAuxiliary(auxiliary);
    if (!historyFresh) {
      let ok = false;
      try {
        ok = await reconcileHistory(live, generation);
      } catch (error) {
        // History failure does NOT settle: keep current state (spinner
        // stays) rather than guessing idle/interrupted from a stale read.
        logger.warn("opencode", "runtime.reconcile_history_failed", {
          reason,
          errorType: error instanceof Error ? error.name : typeof error,
        });
        return;
      }
      if (!ok) return;
    }
    if (!isLive(live)) return;
    if (state.activityRevision !== expectedRevision) return;
    // A stale probe whose dispatch was dropped must not settle: a live
    // busy event may have bumped the revision to exactly expectedRevision
    // while restoring "running" activity. Only a current not-running
    // activity may settle.
    if (state.activity !== "not-running") return;
    if (hasPendingUserPrompt() || hasBlockingCancellationIntent() || hasSubmissionPending()) return;
    // A failed auxiliary read is not an empty pending set. The entries held
    // may be stale, but the read proved nothing about what is pending NOW, so
    // the settle would be a guess. The next silence probe re-reads.
    if (state.auxiliary.permissions !== "current" || state.auxiliary.forms !== "current") {
      logger.warn("opencode", "runtime.reconcile_auxiliary_unavailable", { reason });
      return;
    }

    const evidence = {
      serverEventId: null,
      durableAggregateId: null,
      durableSeq: null,
      durableVersion: null,
    };
    const findLastAssistantId = (): string | null =>
      [...state.messageOrder]
        .reverse()
        .map((id) => state.messages[id])
        .find((message) => message?.role === "assistant")?.id ?? null;
    const exec = state.execution;
    const boundAssistantId =
      exec.type === "streaming" || exec.type === "executing" ? exec.assistantMessageId : null;
    const targetId = boundAssistantId ?? findLastAssistantId();

    // Incomplete = live parts still open, or the refreshed snapshot's
    // assistant message has no completion time. The probe already proved
    // not-running, so an uncompleted snapshot means interrupted, not success -
    // decisive here, not only when the live parts happened to look open
    // before the read. A completed snapshot wins over stale live parts, and a
    // completed message that carries an error is a finished FAILED turn, not
    // a success.
    const targetMessage = targetId ? state.messages[targetId] : undefined;
    const source = targetMessage?.source;
    const sourceAssistant = source?.type === "assistant" ? source : null;
    const sourceCompleted = sourceAssistant?.time.completed !== undefined;
    const sourceErrored =
      sourceAssistant?.error !== undefined || sourceAssistant?.finish === "error";
    let incomplete = isAssistantMessageIncomplete(targetId);
    if (sourceCompleted) incomplete = sourceErrored;
    else if (sourceAssistant !== null) incomplete = true;

    if (incomplete) {
      const error: V2SafeError = {
        kind: "unknown",
        message: "OpenCode V2 execution ended without completing the response",
      };
      executionFacts.recordOutcome({
        outcome: "interrupted",
        attribution: "unattributed",
        binding: { kind: "unbound" },
        evidence,
      });
      // Terminal for this execution: clear the stop target so the
      // projection stops reporting active work. (markSessionUnknown
      // alone deliberately preserves activeExecution — that pin is for
      // unknown activity, not for a settled interruption.)
      executionFacts.clearActiveExecution();
      executionFacts.markSessionUnknown(evidence);
      dispatch({
        type: "execution_reconciled",
        outcome: "interrupted",
        assistantMessageId: targetId,
        error,
      });
      logger.warn("opencode", "runtime.execution_reconciled_interrupted", { reason });
      return;
    }
    executionFacts.markSessionIdle(evidence);
    dispatch({ type: "execution_reconciled", outcome: "idle", assistantMessageId: null });
    logger.info("opencode", "runtime.execution_reconciled_idle", { reason });
  }

  /**
   * Stale-running reconciliation: probe authoritative activity; only a
   * definitive `not-running` (with fresh reads and clean guards) settles.
   * Unknown/failed probes keep current state. One probe in flight;
   * concurrent triggers join it.
   */
  async function reconcileStaleExecution(reason: string): Promise<void> {
    if (disposed || !deps) return;
    if (reconcileInFlight) return reconcileInFlight;
    // Nothing active to reconcile (e.g. a post-cancel probe landing
    // after a silence settle already finished the turn).
    if (!projection.hasActiveSessionWork) return;
    const live = currentAttempt;
    if (!live?.generation || live.hydrating) return;
    const revisionAtStart = state.activityRevision;
    reconcileInFlight = serializeAuthoritative(async () => {
      let activity: V2ActivityState;
      try {
        activity = await deps.fetchActivity({
          conversationId: deps.conversationId,
          sessionId: client.sessionId,
          signal: live.signals.connectionSignal,
        });
      } catch (error) {
        if (!isLive(live)) return;
        logger.warn("opencode", "runtime.activity_probe_failed", {
          reason,
          errorType: error instanceof Error ? error.name : typeof error,
        });
        dispatch({ type: "activity_probed", activity: "unknown", revision: revisionAtStart });
        return;
      }
      if (!isLive(live)) return;
      dispatch({ type: "activity_probed", activity, revision: revisionAtStart });
      if (activity !== "not-running") return;
      // Dropped (stale-revision) dispatch: activity was not recorded.
      if (state.activity !== "not-running" || state.activityRevision !== revisionAtStart + 1) {
        return;
      }
      await settleFromProbe(live, revisionAtStart + 1, reason, false);
    });
    try {
      await reconcileInFlight;
    } catch (error) {
      logger.warn("opencode", "runtime.reconcile_failed", {
        reason,
        errorType: error instanceof Error ? error.name : typeof error,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    } finally {
      reconcileInFlight = null;
    }
  }

  function armSilenceTimer(): void {
    if (disposed) return;
    if (silenceTimer) clearTimeout(silenceTimer);
    silenceTimer = null;
    if (!projection.hasActiveSessionWork) return;
    const delays = cfg.reconcileSilenceDelaysMs;
    const delay =
      delays[Math.min(silenceBackoffIndex, delays.length - 1)] ?? V2_FIRST_SILENCE_DELAY_MS;
    silenceTimer = setTimeout(() => {
      silenceTimer = null;
      if (disposed) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        armSilenceTimer();
        return;
      }
      if (!projection.hasActiveSessionWork) return;
      silenceBackoffIndex = Math.min(silenceBackoffIndex + 1, delays.length - 1);
      void reconcileStaleExecution("silence");
      armSilenceTimer();
    }, delay);
  }

  /** Any applied turn event proves the stream is alive: reset backoff. */
  function noteTurnEvent(): void {
    lastTurnEventAt = Date.now();
    silenceBackoffIndex = 0;
    armSilenceTimer();
  }

  /**
   * Whether an event is evidence about THIS session's turn.
   *
   * `/api/event` is server-wide, so another session's activity must not reset
   * this session's silence ladder - that would let a busy neighbour starve the
   * stale-running trigger forever. Events with no session id are server
   * lifecycle events and count as activity.
   */
  function isThisSessionEvent(event: V2Event): boolean {
    const data: unknown = event.data;
    if (data === null || typeof data !== "object" || !("sessionID" in data)) return true;
    const sessionId = (data as { readonly sessionID?: unknown }).sessionID;
    return typeof sessionId !== "string" || sessionId === client.sessionId;
  }

  function maybeProbeOnWake(): void {
    if (disposed || reconcileInFlight) return;
    if (!projection.hasActiveSessionWork) return;
    const firstDelay = cfg.reconcileSilenceDelaysMs[0] ?? V2_FIRST_SILENCE_DELAY_MS;
    if (Date.now() - lastTurnEventAt < firstDelay) return;
    // One probe per silence window, not per focus event: issuing the probe
    // starts a new observation window, and the silence ladder keeps its own
    // backoff untouched.
    lastTurnEventAt = Date.now();
    void reconcileStaleExecution("wake");
  }

  function onWakeVisibility(): void {
    if (document.visibilityState === "visible") maybeProbeOnWake();
  }
  function onWakePageShow(event: PageTransitionEvent): void {
    if (event.persisted) maybeProbeOnWake();
  }

  function installWakeListeners(): void {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    document.addEventListener("visibilitychange", onWakeVisibility);
    window.addEventListener("focus", maybeProbeOnWake);
    window.addEventListener("pageshow", onWakePageShow);
    window.addEventListener("online", maybeProbeOnWake);
  }

  function removeWakeListeners(): void {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    document.removeEventListener("visibilitychange", onWakeVisibility);
    window.removeEventListener("focus", maybeProbeOnWake);
    window.removeEventListener("pageshow", onWakePageShow);
    window.removeEventListener("online", maybeProbeOnWake);
  }

  function schedulePostCancelProbe(): void {
    if (disposed) return;
    const timer = setTimeout(() => {
      postCancelTimers.delete(timer);
      void reconcileStaleExecution("cancel");
    }, cfg.postCancelProbeDelayMs);
    postCancelTimers.add(timer);
  }

  /**
   * Establishes one connection attempt and hydrates it.
   *
   * The attempt is minted synchronously and the returned promise is recorded as
   * THAT attempt's load, so every caller — the retry timer, `ensureLoaded`, a
   * manual `load()` — either joins the attempt in flight or starts one only
   * after it has failed. Recording the load here rather than at each call site
   * is what keeps a retry-started attempt from being duplicated by a concurrent
   * `load()`.
   */
  function startConnection(): Promise<void> {
    if (disposed)
      return Promise.reject(
        new V2ControllerError({ kind: "aborted", message: V2_DISPOSED_MESSAGE }),
      );
    const live = beginAttempt();
    const started = Promise.race([
      runAttempt(live),
      // A superseded attempt's hydration may never finish (a hung history read
      // is the normal case), so waiting for its load promise alone would pin a
      // caller to an attempt that no longer exists. Racing the attempt's
      // replacement settles the load as the sentinel `awaitReady()` follows.
      live.superseded.then(() => {
        throw new AttemptSupersededError(live.id);
      }),
      // A real failure is not a replacement. Readiness cannot deliver it to a
      // load that is still hydrating (the gate is only awaited after the
      // history reads), and a terminal failure never settles `superseded`, so
      // the load would stay pinned to an attempt that is already dead. Racing
      // the attempt's own failure settles it as the failure itself.
      live.failure.then((error: unknown) => {
        throw error;
      }),
    ]).catch((error: unknown) => {
      // This attempt's own slot, so a newer attempt's promise cannot be
      // dropped from here (M2).
      live.setLoad(null);
      throw error;
    });
    live.setLoad(started);
    return started;
  }

  /**
   * Connects and hydrates one attempt.
   *
   * Every branch checks the attempt's liveness before it dispatches, settles
   * readiness, or lets a failure reach the retry scheduler, so a superseded
   * attempt cannot mutate, settle or tear down the attempt that replaced it
   * (M2, L4).
   *
   * A hydration that fails is routed to the same retry path as a connection
   * that fails, so a failed history read reaches a defined state — reconnect
   * within the budget, or terminal failure — instead of freezing (M4).
   *
   * @param live - The attempt this call owns.
   */
  async function runAttempt(live: Attempt): Promise<void> {
    let currentGeneration: OpenCodeV2Generation;
    try {
      currentGeneration = await client.connect(live.signals);
    } catch (error) {
      const safe = safeError(error, "OpenCode V2 connection failed");
      if (isLive(live)) {
        live.fail(new V2ControllerError(safe));
        dispatch({ type: "load_failed", error: safe });
        pipeline.scheduleReconnect(live, safe);
      }
      throw new V2ControllerError(safe);
    }
    if (!isLive(live)) {
      // Superseded between the connect and here. Close only this attempt's
      // stream, and report supersession rather than a runtime failure.
      await currentGeneration.events.close();
      throw new AttemptSupersededError(live.id);
    }
    live.adopt(currentGeneration);
    live.beginHydration();
    void pipeline.consume(live);
    try {
      await hydrate(live);
      if (!isLive(live)) throw new AttemptSupersededError(live.id);
      // The attempt completed its hydration while it still owned the runtime:
      // only this outcome may settle readiness and reset the retry budget
      // (M1, L4).
      live.markReady();
      pipeline.resetAttempt();
    } catch (error) {
      if (disposed) return;
      if (live.retired) throw new AttemptSupersededError(live.id);
      const safe = safeError(error, "OpenCode V2 runtime failed to load");
      live.fail(new V2ControllerError(safe));
      dispatch({ type: "load_failed", error: safe });
      // The held events of a failed attempt are dropped by the ATTEMPT boundary
      // (`beginAttempt`), which every retry goes through. Clearing them here as
      // well would be a second site for one mechanism, and a second site that
      // no guard can distinguish from the first: removing either alone changes
      // nothing observable.
      pipeline.scheduleReconnect(live, safe);
      throw new V2ControllerError(safe);
    } finally {
      // Structural, so no exit path can leave the transcript buffering
      // behind a hydration that is not happening (M4).
      live.endHydration();
    }
  }

  async function ensureLoaded(): Promise<void> {
    const existing = currentAttempt?.load() ?? null;
    if (existing) return existing;
    // The automatic budget is spent. Waiting for readiness is not a user
    // asking to reconnect, so it reports the failure that ended the retries
    // instead of quietly spending an attempt the budget does not have (D2).
    if (pipeline.isExhausted()) throw new V2ControllerError(terminalFailure());
    // D2: manual load during a pending timer cancels the timer and takes over.
    pipeline.cancelReconnect();
    return startConnection();
  }

  /**
   * The failure the runtime stopped reconnecting on.
   *
   * A terminal failure always leaves `load: error`, so the state carries the
   * cause. The fallback exists only so a latched runtime can never be mistaken
   * for a healthy one.
   */
  function terminalFailure(): V2SafeError {
    return state.load.type === "error"
      ? state.load.error
      : { kind: "network", message: V2_EXHAUSTED_MESSAGE };
  }

  /**
   * Explicit manual recovery.
   *
   * Starts a fresh attempt even after the automatic budget is spent, because
   * the budget limits retries the runtime schedules by itself, not a person
   * asking again. The exhausted attempt stays retired and is replaced. The
   * retry counter is deliberately NOT reset: an attempt this call starts that
   * fails again is terminal, rather than earning a fresh round of automatic
   * retries.
   */
  async function retry(): Promise<void> {
    pipeline.cancelReconnect();
    // A manual retry is an explicit user action: give it a fresh budget so the
    // automatic ladder is available again if this attempt fails. The automatic
    // path still resets the budget only after successful hydration.
    pipeline.resetAttempt();
    return startConnection();
  }

  async function refresh(): Promise<void> {
    await awaitReady();
    const live = currentAttempt;
    const generation = requireGeneration();
    dispatch({ type: "load_started", reason: "refresh" });
    try {
      const session = await generation.operations.sessionGet({
        sessionID: client.sessionId,
      });
      // A takeover while the read was in flight must not let this attempt
      // commit state onto the newer attempt (L9).
      if (!live || !isLive(live)) return;
      dispatch({ type: "session_hydrated", session });
      const held = beginHistoryReadScope();
      const snapshot = await history.read(generation);
      if (!live || !isLive(live)) return;
      history.commit(snapshot, historyMerge(held));
      dispatch({ type: "load_completed" });
      if (health.degraded) void reconcileLifecycle();
    } catch (error) {
      const safe = safeError(error, "OpenCode V2 refresh failed");
      dispatch({ type: "load_failed", error: safe });
      throw new V2ControllerError(safe);
    }
  }

  /**
   * Waits until the runtime is ready, following a takeover if one happens.
   *
   * A wait is about the RUNTIME, not about one attempt: if the attempt it was
   * waiting on is superseded, it waits for the attempt that replaced it rather
   * than reporting the replacement as a failure. Only a real failure — a
   * terminal one, or a disposed runtime — is thrown.
   *
   * The wait is BOUNDED, and the bound covers the WHOLE wait: establishing the
   * connection and hydrating it are the readiness work, so waiting for those
   * outside the deadline would make the deadline describe only the last
   * instant of the wait. The deadline is one ABSOLUTE instant, captured once;
   * every pass re-reads the clock, so a takeover spends the budget that is left
   * rather than restarting it.
   *
   * Expiry stops the WAITER, not the runtime: the attempt keeps hydrating and
   * its gate is left unsettled, so a later call can still observe the runtime
   * come up. A caller that treats the timeout as a dead runtime would report a
   * slow one as broken.
   *
   * Disposal is different, and is not a timeout: the runtime is gone, so the
   * waiter stops waiting the moment the attempt it was waiting on is retired,
   * and reports the typed `aborted` failure on the next pass. The hydration that
   * was in flight keeps its own promise; only this wait ends.
   */
  async function awaitReady(): Promise<void> {
    const deadline = cfg.nowMs() + cfg.readyTimeoutMs;
    for (;;) {
      const remaining = deadline - cfg.nowMs();
      if (remaining <= 0) throw readyTimeoutError();
      try {
        await withDeadline(ensureLoaded(), remaining);
      } catch (error) {
        if (error instanceof AttemptSupersededError) continue;
        if (error instanceof StartupTimeoutError) throw readyTimeoutError();
        throw error;
      }
      const live = currentAttempt;
      if (live === null) continue;
      try {
        await live.gate.waitWithDeadline(Math.max(0, deadline - cfg.nowMs()));
      } catch (error) {
        if (error instanceof AttemptSupersededError) continue;
        if (error instanceof StartupTimeoutError) throw readyTimeoutError();
        throw error;
      }
      return;
    }
  }

  /** The typed error a wait that ran out of time reports. */
  function readyTimeoutError(): V2ControllerError {
    return new V2ControllerError({
      kind: "network",
      message: `OpenCode V2 runtime was not ready within ${cfg.readyTimeoutMs}ms`,
    });
  }

  async function reconcileStagedRevert(): Promise<void> {
    await awaitReady();
    const live = currentAttempt;
    const generation = requireGeneration();
    try {
      const session = await generation.operations.sessionGet({
        sessionID: client.sessionId,
      });
      if (!live || !isLive(live)) return;
      dispatch({ type: "session_hydrated", session });
      if (session.revert !== undefined) {
        dispatch({ type: "revert_recovery_clearing", userMessageId: session.revert.messageID });
        await generation.operations.revertClear({ sessionID: client.sessionId });
        if (!live || !isLive(live)) return;
      }
      const verified = await generation.operations.sessionGet({
        sessionID: client.sessionId,
      });
      if (!live || !isLive(live)) return;
      const held = beginHistoryReadScope();
      const snapshot = await history.read(generation);
      if (!live || !isLive(live)) return;
      history.commit(snapshot, historyMerge(held));
      if (verified.revert !== undefined) throw new Error("staged revert remains");
      dispatch({ type: "revert_recovery_cleared" });
    } catch (error) {
      const safe = safeError(error, "OpenCode V2 staged recovery failed");
      dispatch({
        type: "revert_recovery_failed",
        userMessageId: state.execution.type === "reverting" ? state.execution.userMessageId : null,
        error: safe,
      });
      throw new V2ControllerError(safe);
    }
  }

  function startPromptReconciliation(messageId: string): void {
    if (disposed) return;
    const record = prompts.get(messageId);
    if (
      !record ||
      record.verdict === "admitted" ||
      record.terminal === "disposed" ||
      record.terminal === "definitive-failure"
    ) {
      return;
    }
    prompts.markAmbiguous(messageId, {
      sessionId: client.sessionId,
      promptId: messageId,
      source: "reconciliation",
    });
    publish();
    if (activePromptReconciliations.has(messageId)) return;
    activePromptReconciliations.add(messageId);
    void (async () => {
      const overallDeadline = Date.now() + Math.max(cfg.promptAdmissionTimeoutMs, 5_000);
      const overallController = new AbortController();
      const overallTimer = setTimeout(
        () => overallController.abort(),
        Math.max(0, overallDeadline - Date.now()),
      );
      try {
        while (Date.now() < overallDeadline && !overallController.signal.aborted) {
          if (disposed) return;
          const currentRecord = prompts.get(messageId);
          if (
            !currentRecord ||
            currentRecord.verdict === "admitted" ||
            currentRecord.terminal === "disposed" ||
            currentRecord.terminal === "definitive-failure"
          ) {
            return;
          }
          const gen = currentAttempt?.generation ?? null;
          if (!gen) {
            const remaining = overallDeadline - Date.now();
            if (remaining <= 0) break;
            await new Promise((resolve) => setTimeout(resolve, Math.min(250, remaining)));
            continue;
          }
          const result = await reconcilePromptById(messageId, {
            generation: gen,
            signal: overallController.signal,
            deadline: overallDeadline,
          });
          if (result === "admitted") return;
          const remaining = overallDeadline - Date.now();
          if (remaining <= 0 || overallController.signal.aborted) break;
          await new Promise((resolve) => setTimeout(resolve, Math.min(250, remaining)));
        }
      } finally {
        clearTimeout(overallTimer);
        overallController.abort();
        activePromptReconciliations.delete(messageId);
      }
    })();
  }

  async function reconcilePromptById(
    messageId: string,
    options: { generation?: OpenCodeV2Generation; signal?: AbortSignal; deadline?: number } = {},
  ): Promise<"admitted" | "absent" | "unresolved"> {
    const generation = options.generation ?? currentAttempt?.generation ?? null;
    if (!generation) return "unresolved";

    const isGenerationCurrent = (): boolean =>
      !disposed && generation === (currentAttempt?.generation ?? null);

    const canMutatePromptState = (): boolean => {
      if (!isGenerationCurrent()) return false;
      const record = prompts.get(messageId);
      return !!record && record.terminal !== "disposed" && record.terminal !== "definitive-failure";
    };

    const overallDeadline = options.deadline;
    const overallRemaining = (): number =>
      overallDeadline === undefined ? Number.POSITIVE_INFINITY : overallDeadline - Date.now();
    const overallExpired = (): boolean =>
      options.signal?.aborted === true || overallRemaining() <= 0;

    const withRequestDeadline = async <T>(
      operation: (signal: AbortSignal) => Promise<T>,
    ): Promise<T> => {
      const remaining = overallRemaining();
      if (remaining <= 0 || options.signal?.aborted) {
        throw new Error("reconciliation deadline exceeded");
      }
      const perRequestTimeoutMs = Math.min(
        2_000,
        Math.max(100, cfg.promptAdmissionTimeoutMs),
        remaining,
      );
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      if (options.signal) {
        if (options.signal.aborted) controller.abort();
        else options.signal.addEventListener("abort", onAbort, { once: true });
      }
      const timer = setTimeout(() => controller.abort(), perRequestTimeoutMs);
      try {
        return await operation(controller.signal);
      } finally {
        clearTimeout(timer);
        if (options.signal) options.signal.removeEventListener("abort", onAbort);
      }
    };

    const localInbox = Object.values(state.inboxById).find((record) => record.id === messageId);
    if (localInbox !== undefined) {
      if (canMutatePromptState()) {
        prompts.enrich(messageId, {
          sessionId: client.sessionId,
          promptId: messageId,
          source: "local-observation",
          inboxId: localInbox.id,
          delivery: localInbox.delivery,
          establishedRequestCorrelation: true,
        });
        prompts.settleVerdict(messageId, "admitted", {
          sessionId: client.sessionId,
          promptId: messageId,
          source: "local-observation",
          inboxId: localInbox.id,
          delivery: localInbox.delivery,
          establishedRequestCorrelation: true,
        });
        publish();
      }
      return "admitted";
    }
    if (
      state.messages[messageId] !== undefined &&
      !state.optimisticMessageIds.includes(messageId)
    ) {
      if (canMutatePromptState()) {
        prompts.enrich(messageId, {
          sessionId: client.sessionId,
          promptId: messageId,
          source: "history",
          serverMessageId: messageId,
        });
        prompts.settleVerdict(messageId, "admitted", {
          sessionId: client.sessionId,
          promptId: messageId,
          source: "history",
          serverMessageId: messageId,
        });
        publish();
      }
      return "admitted";
    }

    try {
      if (overallExpired()) return "unresolved";
      const inboxResp = await withRequestDeadline((signal) =>
        generation.operations.inboxList({ sessionID: client.sessionId }, { signal }),
      );
      if (overallExpired() || !isGenerationCurrent()) return "unresolved";
      const inboxItems = Array.isArray(inboxResp) ? inboxResp : ((inboxResp as any)?.data ?? []);
      const inboxItem = inboxItems.find((item: any) => item.id === messageId);
      if (inboxItem) {
        if (canMutatePromptState()) {
          const normalized =
            inboxItem?.type === "user"
              ? inboxRecordFromUser(inboxItem)
              : {
                  id: inboxItem.id,
                  sessionId: inboxItem.sessionID,
                  type: inboxItem.type,
                  delivery: inboxItem.delivery,
                };
          dispatch({ type: "inbox_recorded", record: normalized });
          prompts.enrich(messageId, {
            sessionId: client.sessionId,
            promptId: messageId,
            source: "inbox-list",
            inboxId: normalized.id,
            delivery: normalized.delivery,
            establishedRequestCorrelation: true,
          });
          prompts.settleVerdict(messageId, "admitted", {
            sessionId: client.sessionId,
            promptId: messageId,
            source: "inbox-list",
            inboxId: normalized.id,
            delivery: normalized.delivery,
            establishedRequestCorrelation: true,
          });
          publish();
        }
        return "admitted";
      }

      let cursor: string | undefined;
      const seen = new Set<string>();
      let incomplete = false;
      for (let page = 0; page < 100; page++) {
        if (overallExpired() || !isGenerationCurrent()) return "unresolved";
        const params: any = { sessionID: client.sessionId, limit: 100 };
        if (cursor) params.cursor = cursor;
        else params.order = "asc";
        try {
          const msgResp: any = await withRequestDeadline((signal) =>
            generation.history.list(params, { signal }),
          );
          if (overallExpired() || !isGenerationCurrent()) return "unresolved";
          const messages = msgResp?.data ?? msgResp?.messages ?? [];
          if (messages.some((msg: any) => msg.id === messageId)) {
            if (canMutatePromptState()) {
              prompts.enrich(messageId, {
                sessionId: client.sessionId,
                promptId: messageId,
                source: "history",
                serverMessageId: messageId,
              });
              prompts.settleVerdict(messageId, "admitted", {
                sessionId: client.sessionId,
                promptId: messageId,
                source: "history",
                serverMessageId: messageId,
              });
              publish();
            }
            return "admitted";
          }
          const next = msgResp?.cursor?.next;
          if (!next) break;
          if (seen.has(next) || messages.length === 0 || page === 99) {
            incomplete = true;
            break;
          }
          seen.add(next);
          cursor = next;
        } catch {
          incomplete = true;
          break;
        }
      }
      if (incomplete || overallExpired()) return "unresolved";
      return "unresolved";
    } catch {
      return "unresolved";
    }
  }

  async function reconcilePendingPrompt(
    messageId: string,
  ): Promise<"admitted" | "absent" | "unresolved"> {
    await awaitReady();
    return reconcilePromptById(messageId);
  }

  /**
   * One authoritative re-read of everything a lifecycle transition writes.
   *
   * It repairs the thread snapshot (session, auxiliary sets, transcript) so the
   * facts are proven against the server rather than assumed from a rollback.
   * Prompt admission that the lost event carried is settled separately by the
   * existing prompt reconciliation, which validates each prompt by its own
   * evidence.
   */
  async function reconcileLifecycleOnce(): Promise<boolean> {
    return serializeAuthoritative(() => reconcileLifecycleOnceInner());
  }

  async function reconcileLifecycleOnceInner(): Promise<boolean> {
    if (disposed) return false;
    const live = currentAttempt;
    const generation = live?.generation ?? null;
    if (!live || !generation) return false;
    try {
      const session = await generation.operations.sessionGet({ sessionID: client.sessionId });
      if (!isLive(live)) return false;
      const auxiliary = await loadAuxiliary(generation);
      if (!isLive(live)) return false;
      const held = beginHistoryReadScope();
      const snapshot = await history.read(generation);
      if (!isLive(live)) return false;
      const outcome = runLifecycleTransition(
        "reconcile-lifecycle",
        () => {
          dispatch({ type: "session_hydrated", session });
          applyAuxiliary(auxiliary);
          history.commit(snapshot, historyMerge(held));
          dispatch({ type: "load_completed" });
        },
        { allowWhileDegraded: true },
      );
      return outcome === "committed";
    } catch (error) {
      logger.warn("opencode", "runtime.lifecycle_reconcile_attempt_failed", {
        errorType: error instanceof Error ? error.name : typeof error,
      });
      return false;
    }
  }

  /**
   * Bounded reconciliation of a degraded lifecycle.
   *
   * Idempotent: concurrent callers join the same run. A run that exhausts its
   * attempts leaves the runtime VISIBLY degraded (`recovering: false`) rather
   * than spinning; `reconcileLifecycle`, a reconnect and a manual refresh can
   * all start a fresh run later.
   */
  async function reconcileLifecycle(): Promise<void> {
    if (disposed || !health.degraded) return;
    if (lifecycleReconciliation) return lifecycleReconciliation;
    lifecycleReconciliation = (async () => {
      try {
        for (let attempt = 1; attempt <= cfg.lifecycleRecoveryAttempts; attempt += 1) {
          if (disposed || !health.degraded) return;
          health = { ...health, recoveryAttempts: attempt, recovering: true };
          publish();
          const recovered = await reconcileLifecycleOnce();
          if (disposed || !health.degraded) return;
          if (!recovered) continue;
          health = { degraded: false, reason: null, recoveryAttempts: 0, recovering: false };
          publish();
          // The event that faulted may have carried an admission. Re-run the
          // evidence-validating prompt reconciliation for every unresolved
          // prompt; execution facts come from the re-read above.
          for (const record of prompts.getSnapshot().records) {
            if (record.verdict !== "admitted" && record.terminal === null) {
              startPromptReconciliation(record.promptId);
            }
          }
          return;
        }
        health = { ...health, recovering: false };
        publish();
      } finally {
        lifecycleReconciliation = null;
      }
    })();
    return lifecycleReconciliation;
  }

  async function awaitPromptAdmission(messageId: string): Promise<V2PromptAdmissionResult> {
    const current = prompts.getAdmissionResult(messageId);
    if (current !== null) return current;
    // No verdict yet: wait for any admission verdict (including ambiguous).
    return prompts.awaitAdmissionObserved(messageId);
  }

  async function applySelection(): Promise<void> {
    if (!currentAttempt?.generation)
      throw new V2ControllerError({
        kind: "not-found",
        message: "OpenCode V2 generation is unavailable",
      });
    if (state.execution.type !== "idle" && state.execution.type !== "error") return;
    if (modelChanged(state.model, state.desiredModel) && state.desiredModel !== null) {
      await requireGeneration().operations.switchModel({
        sessionID: client.sessionId,
        model: modelInput(state.desiredModel),
      });
    }
    if (agentChanged(state.agent, state.desiredAgent) && state.desiredAgent !== null) {
      await requireGeneration().operations.switchAgent({
        sessionID: client.sessionId,
        agent: state.desiredAgent,
      });
    }
  }

  async function sendMessage(
    message: AppendMessage,
    options: V2PromptOptions = {},
  ): Promise<V2PromptSubmission> {
    await awaitReady();
    if (state.revertRecovery.type !== "none")
      throw new V2ControllerError({
        kind: "recovery-required",
        message: V2_RECOVERY_REQUIRED_MESSAGE,
      });
    const generation = requireGeneration();
    const activeGeneration = generation;
    const customId = message.metadata?.custom?.[V2_PROMPT_MESSAGE_ID_KEY];
    const messageId =
      options.messageId ?? (typeof customId === "string" ? customId : createV2MessageId());
    if (!isLocalV2MessageId(messageId))
      throw new TypeError("OpenCode V2 prompt message id must start with msg_");

    if (health.degraded)
      throw new V2ControllerError({
        kind: "recovery-required",
        message: "OpenCode V2 lifecycle is being reconciled; retry shortly",
      });
    const created = prompts.create(client.sessionId, messageId);
    if (created.ok === false) {
      // Refused BEFORE dispatch: nothing was sent, so this is not a network or
      // server failure, and the capacity that caused it is recoverable.
      logger.warn("opencode", "runtime.prompt_capacity_backpressure", {
        size: created.capacity.size,
        hardCap: created.capacity.hardCap,
        protectedCount: created.capacity.protectedCount,
      });
      throw {
        kind: "capacity-backpressure",
        error: { kind: "capacity", message: created.message },
        capacity: created.capacity,
      } satisfies V2PromptSendError;
    }

    try {
      await applySelection();
    } catch (error) {
      // Nothing was dispatched: the prompt is definitively not admitted. Settle
      // the record so it is terminal (and therefore evictable) instead of
      // leaving an unprotected, non-evictable "submitting" record behind. No
      // protections were acquired yet (they are acquired after selection), and
      // no optimistic message was dispatched, so there is nothing to roll back.
      prompts.settleVerdict(messageId, "definitive-failure");
      throw error;
    }
    const payload = toV2PromptInput(message);
    const localMessage = optimisticMessage(message, messageId);
    dispatch({ type: "prompt_submitting", message: localMessage });

    const admissionToken = prompts.acquireProtection(
      messageId,
      "admission-waiter",
      `send:${messageId}`,
    );
    const controllerToken = prompts.acquireProtection(
      messageId,
      "controller-binding",
      `bind:${messageId}`,
    );
    const admissionPromise = prompts.awaitAdmissionWithDeadline(
      messageId,
      cfg.promptAdmissionTimeoutMs,
    );

    const input: SessionPromptInput = {
      sessionID: client.sessionId,
      id: messageId,
      text: payload.text,
      files: payload.files,
      agents: payload.agents,
      skills: payload.skills,
      delivery: options.delivery ?? "steer",
    };
    let definitiveError: V2SafeError | null = null;
    const promptRequest = Promise.resolve()
      .then(() => activeGeneration.operations.prompt(input))
      .then((response) => {
        if (disposed) {
          prompts.settleVerdict(messageId, "disposed");
          return;
        }
        if (currentAttempt?.generation !== activeGeneration) {
          // A response from a superseded attempt is STALE evidence: it belongs to
          // a generation this runtime no longer trusts. Reject it and reconcile
          // against the current generation instead of admitting from old wire.
          logger.warn("opencode", "runtime.stale_prompt_response_ignored", {
            reason: "generation-superseded",
          });
          startPromptReconciliation(messageId);
          return;
        }
        const outcome = runLifecycleTransition(`prompt-response:${messageId}`, () => {
          const current = prompts.get(messageId);
          if (current?.verdict === "admitted") return;
          const normalized = inboxRecordFromUser(response);
          dispatch({ type: "inbox_recorded", record: normalized });
          prompts.enrich(messageId, {
            sessionId: client.sessionId,
            promptId: messageId,
            source: "http-response",
            inboxId: normalized.id,
            delivery: normalized.delivery,
            establishedRequestCorrelation: true,
          });
          prompts.settleVerdict(messageId, "admitted", {
            sessionId: client.sessionId,
            promptId: messageId,
            source: "http-response",
            inboxId: normalized.id,
            delivery: normalized.delivery,
            establishedRequestCorrelation: true,
          });
          afterCommit(() => upgradeAndDispatchQueuedCancelIntents(messageId, normalized.id));
        });
        if (outcome === "failed") definitiveError = null;
      })
      .catch((error: unknown) => {
        if (disposed) {
          prompts.settleVerdict(messageId, "disposed");
          return;
        }
        if (currentAttempt?.generation !== activeGeneration) {
          logger.warn("opencode", "runtime.stale_prompt_response_ignored", {
            reason: "generation-superseded",
          });
          startPromptReconciliation(messageId);
          return;
        }
        const definitive = isDefinitiveFailure(error);
        const outcome = runLifecycleTransition(`prompt-failure:${messageId}`, () => {
          const current = prompts.get(messageId);
          if (current?.verdict === "admitted") return;
          if (definitive) {
            dispatch({ type: "prompt_removed", messageId });
            definitiveError = safeError(error, V2_DEFINITIVE_FAILURE_MESSAGE);
            prompts.settleVerdict(messageId, "definitive-failure");
            return;
          }
          afterCommit(() => startPromptReconciliation(messageId));
        });
        if (outcome === "failed") definitiveError = null;
      });
    void promptRequest;

    const result = await admissionPromise;
    if (admissionToken) prompts.releaseProtection(messageId, admissionToken);
    if (controllerToken) prompts.releaseProtection(messageId, controllerToken);
    // Releasing the last protection makes an admitted prompt evictable, which is
    // what lifts capacity backpressure. Publish so the composer is re-enabled
    // as soon as the slot exists, instead of waiting for an unrelated event.
    if ((admissionToken || controllerToken) && !disposed) publish();
    const finalRecord = prompts.get(messageId);
    if (result === "admitted" && finalRecord) {
      return {
        messageId,
        inboxId: finalRecord.inboxId.value,
        delivery: finalRecord.delivery.value,
      };
    }
    if (result === "disposed") throw { kind: "disposed" } satisfies V2PromptSendError;
    if (result === "ambiguous") {
      startPromptReconciliation(messageId);
      throw {
        kind: "ambiguous",
        error: definitiveError ?? {
          kind: "network",
          message: "OpenCode V2 prompt admission could not be proven",
        },
      } satisfies V2PromptSendError;
    }
    throw {
      kind: "definitive-failure",
      error: definitiveError ?? {
        kind: "network",
        message: "OpenCode V2 prompt admission could not be proven",
      },
    } satisfies V2PromptSendError;
  }

  function newCancellationIntentId(): string {
    nextCancellationIntentId += 1;
    return `cancel_${client.sessionId}_${nextCancellationIntentId}`;
  }

  function newDispatchId(): string {
    nextDispatchId += 1;
    return `dispatch_${client.sessionId}_${nextDispatchId}`;
  }

  async function dispatchQueuedPromptCancellation(intentId: string): Promise<void> {
    const intent = cancellationFacts.getIntent(intentId);
    if (!intent) return;
    if (intent.operation !== "cancel-queued-prompt" || intent.target.kind !== "queued-prompt")
      return;
    if (intent.target.inboxId === null) {
      cancellationFacts.resolveNonConfirmed(intentId, "unknown", "missing-inbox-id");
      publish();
      return;
    }
    if (intent.dispatchId !== null) return; // duplicate dispatch prevention
    const generation = currentAttempt?.generation ?? null;
    if (!generation) {
      cancellationFacts.resolveNonConfirmed(intentId, "unknown", "generation-unavailable");
      publish();
      return;
    }
    const dispatchId = newDispatchId();
    cancellationFacts.markDispatching(intentId, dispatchId);
    publish();
    try {
      await generation.operations.inboxCancel({
        sessionID: client.sessionId,
        inboxID: intent.target.inboxId,
      });
      // A disposed or superseded runtime must not let a stale dispatch response
      // mutate current lifecycle facts.
      if (disposed || currentAttempt?.generation !== generation) return;
      cancellationFacts.recordDispatchResponse(intentId, {
        at: Date.now(),
        ok: true,
        status: null,
        interrupted: null,
        errorKind: null,
      });
      // Void response is evidence only, never confirmation.
      publish();
    } catch (error) {
      if (disposed || currentAttempt?.generation !== generation) return;
      cancellationFacts.recordDispatchResponse(intentId, {
        at: Date.now(),
        ok: false,
        status: errorStatus(error),
        interrupted: null,
        errorKind: error instanceof Error ? error.name : typeof error,
      });
      cancellationFacts.resolveNonConfirmed(intentId, "unknown", "inbox-cancel-dispatch-failed");
      publish();
    }
  }

  async function dispatchExecutionStop(intentId: string): Promise<void> {
    const intent = cancellationFacts.getIntent(intentId);
    if (!intent) return;
    if (intent.operation !== "stop-current-execution" || intent.target.kind !== "active-execution")
      return;
    if (intent.dispatchId !== null) return;
    const generation = currentAttempt?.generation ?? null;
    if (!generation) {
      cancellationFacts.resolveNonConfirmed(intentId, "unknown", "generation-unavailable");
      publish();
      return;
    }
    const dispatchId = newDispatchId();
    cancellationFacts.markDispatching(intentId, dispatchId);
    publish();
    try {
      const result = await generation.operations.interrupt({ sessionID: client.sessionId });
      if (disposed || currentAttempt?.generation !== generation) return;
      cancellationFacts.recordDispatchResponse(intentId, {
        at: Date.now(),
        ok: true,
        status: null,
        interrupted: result.interrupted,
        errorKind: null,
      });
      // interrupt result is dispatch/response evidence only, never confirmation.
      // Execution cancellation may remain pending/unknown indefinitely.
      cancellationFacts.resolveNonConfirmed(intentId, "unknown", "interrupt-unconfirmed");
      publish();
    } catch (error) {
      if (disposed || currentAttempt?.generation !== generation) return;
      cancellationFacts.recordDispatchResponse(intentId, {
        at: Date.now(),
        ok: false,
        status: errorStatus(error),
        interrupted: null,
        errorKind: error instanceof Error ? error.name : typeof error,
      });
      cancellationFacts.resolveNonConfirmed(intentId, "unknown", "interrupt-dispatch-failed");
      publish();
    }
  }

  async function stopComposer(): Promise<void> {
    if (disposed) return;
    const op = projection.composerStopOperation;
    if (op.kind !== "stop-current-execution") return;
    const intentId = newCancellationIntentId();
    cancellationFacts.requestIntent({
      intentId,
      operation: "stop-current-execution",
      requestedAt: Date.now(),
      target: {
        kind: "active-execution",
        sessionId: client.sessionId,
        promptId: op.promptId,
        inboxId: op.inboxId,
        assistantMessageId: op.assistantMessageId,
        scope: op.scope,
      },
      state: "target-resolved",
    });
    publish();
    await dispatchExecutionStop(intentId);
    schedulePostCancelProbe();
  }

  async function stopSession(): Promise<void> {
    if (disposed) return;
    const intentId = newCancellationIntentId();
    cancellationFacts.requestIntent({
      intentId,
      operation: "stop-current-execution",
      requestedAt: Date.now(),
      target: {
        kind: "active-execution",
        sessionId: client.sessionId,
        promptId: null,
        inboxId: null,
        assistantMessageId: null,
        scope: "session-wide",
      },
      state: "target-resolved",
    });
    publish();
    await dispatchExecutionStop(intentId);
    schedulePostCancelProbe();
  }

  async function cancelQueuedPrompt(promptId: string): Promise<void> {
    if (disposed) return;
    const record = prompts.get(promptId);
    if (!record) return;
    const inboxId = record.inboxId.value;

    // Idempotent: reuse an existing unresolved/non-terminal intent for this queued prompt.
    const existing = Object.values(cancellationFacts.getSnapshot().intentsById).find(
      (intent) =>
        intent.operation === "cancel-queued-prompt" &&
        intent.target.kind === "queued-prompt" &&
        intent.target.promptId === promptId &&
        intent.state !== "confirmed" &&
        intent.state !== "failed" &&
        intent.state !== "superseded",
    );
    if (existing) {
      if (inboxId && existing.target.inboxId === null) {
        cancellationFacts.upgradeTarget(existing.intentId, { ...existing.target, inboxId });
      }
      publish();
      const current = cancellationFacts.getIntent(existing.intentId);
      if (
        current &&
        current.target.kind === "queued-prompt" &&
        current.target.inboxId !== null &&
        current.dispatchId === null &&
        (current.state === "requested" ||
          current.state === "target-resolved" ||
          current.state === "unknown")
      ) {
        await dispatchQueuedPromptCancellation(existing.intentId);
      }
      return;
    }

    const intentId = newCancellationIntentId();
    cancellationFacts.requestIntent({
      intentId,
      operation: "cancel-queued-prompt",
      requestedAt: Date.now(),
      target: {
        kind: "queued-prompt",
        sessionId: client.sessionId,
        promptId,
        inboxId,
      },
      state: inboxId ? "target-resolved" : "requested",
    });
    // Protect admission record while cancellation intent is unresolved.
    prompts.acquireProtection(promptId, "cancellation-intent", `cancel:${intentId}`);
    publish();
    if (inboxId) {
      await dispatchQueuedPromptCancellation(intentId);
    }
    // If inbox id is not yet known, dispatch occurs when target is upgraded by
    // admission evidence (HTTP response/inbox event/reconciliation).
  }

  async function compact(): Promise<void> {
    await awaitReady();
    if (state.revertRecovery.type !== "none")
      throw new V2ControllerError({
        kind: "recovery-required",
        message: V2_RECOVERY_REQUIRED_MESSAGE,
      });
    const generation = requireGeneration();
    const id = createV2MessageId();
    const result = await generation.operations.compact({
      sessionID: client.sessionId,
      id,
      delivery: "steer",
    });
    dispatch({
      type: "compaction_admitted",
      inbox: {
        id: result.id,
        sessionId: result.sessionID,
        type: "compaction",
        delivery: result.delivery,
      },
    });
  }

  async function replyToPermission(
    requestId: string,
    decision: "once" | "always" | "reject",
  ): Promise<void> {
    // The id is CLAIMED before the transport call, not after it. Two clicks on
    // Approve, or a click that races the Auto shield, both reach this function
    // while the first is still awaiting the server: a check that only adds to
    // the set AFTER the await lets both through, and the server answers a
    // second reply to a settled request with an error (M6).
    if (!claimPermission(requestId)) return;
    const generation = requireGeneration();
    const request = state.permissions.find((candidate) => candidate.id === requestId);
    if (!request) {
      releasePermission(requestId);
      throw new V2ControllerError({
        kind: "not-found",
        message: "OpenCode V2 permission was not found",
      });
    }
    try {
      await generation.operations.permissionReply({
        sessionID: client.sessionId,
        requestID: requestId,
        decision,
      });
      // Settled: the claim becomes a record of success, so a later re-hydration
      // does not resurrect the request.
      pendingPermissionReplies.release(requestId);
      answeredPermissions.add(requestId, Date.now());
      dispatch({ type: "permission_answered", requestId });
    } catch (error) {
      // Only a DEFINITIVE failure releases the claim. A network error may mean
      // the server took the reply, and re-sending it would be a second answer
      // to the same request. The claim stays, and the request stays visible so
      // the reader can act on it.
      //
      // A request the server has GONE is the exception: it is not an answer
      // the reader can make, so the card is retired. The client throws this as
      // a TAGGED error, not as a status - see `clientErrors.ts`.
      if (isAlreadySettled(error) || isPermissionNotFoundError(error)) {
        dispatch({ type: "permission_retired", requestId });
        pendingPermissionReplies.release(requestId);
        answeredPermissions.add(requestId, Date.now());
      } else releasePermission(requestId);
      throw error;
    }
  }

  /**
   * Claims a permission request id for an answer.
   *
   * @param requestId - The permission request id.
   * @returns True when this call owns the answer, false when it was already
   * claimed or answered.
   */
  function claimPermission(requestId: string): boolean {
    if (answeredPermissions.has(requestId)) return false;
    if (pendingPermissionReplies.has(requestId)) return false;
    pendingPermissionReplies.add(requestId, Date.now());
    // In flight: protected, so a sweep can never let a second answer through
    // for the same request.
    pendingPermissionReplies.protect(requestId);
    return true;
  }

  /**
   * Releases a permission claim that failed definitively.
   *
   * The id is removed, not just unprotected: the claim exists to stop a second
   * answer while the first is in flight, and the first is over. Leaving the id
   * behind would keep suppressing the reader's retry.
   *
   * @param requestId - The permission request id.
   */
  function releasePermission(requestId: string): void {
    pendingPermissionReplies.release(requestId);
    pendingPermissionReplies.delete(requestId);
  }

  /**
   * Answers the requests that were already pending when the shield came on.
   *
   * The drain is the other automatic path, so it asks the SAME single predicate
   * the arm path asks, with the shield read live: answering is not implied by
   * being called. A request whose action needs no approval is therefore drained
   * even if the shield is off, and nothing else is drained when it is.
   */
  async function reconcileAutoApprove(): Promise<number> {
    await awaitReady();
    let count = 0;
    for (const request of state.permissions) {
      const projected = projectV2Permission(request);
      if (
        projected === null ||
        projected.toolCallId === null ||
        answeredPermissions.has(request.id)
      )
        continue;
      if (!shouldAutoApprove(getAutoPolicy(client.sessionId) ? AUTO : MANUAL, projected.action))
        continue;
      await replyToPermission(request.id, AUTO_RESPONSE);
      count += 1;
    }
    return count;
  }

  async function replyToForm(
    formId: string,
    answer: SessionFormReplyInput["answer"],
  ): Promise<void> {
    // Claimed BEFORE the transport call, for the same reason a permission is:
    // two clicks on Submit both reach this function while the first is still
    // awaiting the server, and the server answers a second reply to a settled
    // form with an error (M6).
    if (!claimForm(formId)) return;
    const generation = requireGeneration();
    try {
      await generation.operations.formReply({
        sessionID: client.sessionId,
        formID: formId,
        answer,
      });
      pendingFormReplies.release(formId);
      formReplies.add(formId, Date.now());
      dispatch({ type: "form_retired", formId });
    } catch (error) {
      // Only a definitive failure releases the claim; a network error may mean
      // the server took the answer.
      //
      // A form the server has ALREADY SETTLED is not a failure at all: the
      // answer reached it, and the request is over. The client throws this as
      // a TAGGED error (`FormAlreadySettledError`), with no status - see
      // `clientErrors.ts`. Treating it as a failure would show the reader an
      // error for a form they already answered.
      if (isAlreadySettled(error)) {
        pendingFormReplies.release(formId);
        formReplies.add(formId, Date.now());
        dispatch({ type: "form_retired", formId });
        return;
      }
      releaseForm(formId);
      throw error;
    }
  }

  async function rejectForm(formId: string): Promise<void> {
    if (!claimForm(formId)) return;
    const generation = requireGeneration();
    try {
      await generation.operations.formCancel({ sessionID: client.sessionId, formID: formId });
      pendingFormReplies.release(formId);
      formReplies.add(formId, Date.now());
      dispatch({ type: "form_retired", formId });
    } catch (error) {
      // A form the server has already settled is not a failure: the request is
      // over. The client throws it as a tagged error, with no status.
      if (isAlreadySettled(error)) {
        pendingFormReplies.release(formId);
        formReplies.add(formId, Date.now());
        dispatch({ type: "form_retired", formId });
        return;
      }
      releaseForm(formId);
      throw error;
    }
  }

  /**
   * Claims a form id for an answer.
   *
   * @param formId - The form id.
   * @returns True when this call owns the answer, false when it was already
   * claimed or answered.
   */
  function claimForm(formId: string): boolean {
    if (formReplies.has(formId)) return false;
    if (pendingFormReplies.has(formId)) return false;
    pendingFormReplies.add(formId, Date.now());
    // In flight: protected, for the same reason as a permission.
    pendingFormReplies.protect(formId);
    return true;
  }

  /**
   * Releases a form claim that failed definitively.
   *
   * The id is removed, not just unprotected - the claim exists to stop a
   * second answer while the first is in flight, and the first is over.
   *
   * @param formId - The form id.
   */
  function releaseForm(formId: string): void {
    pendingFormReplies.release(formId);
    pendingFormReplies.delete(formId);
  }

  async function regenerate(selectedAssistantParentId: string | null): Promise<void> {
    await awaitReady();
    if (state.revertRecovery.type !== "none")
      throw new V2ControllerError({
        kind: "recovery-required",
        message: V2_RECOVERY_REQUIRED_MESSAGE,
      });
    const generation = currentAttempt?.generation ?? null;
    const candidateId = selectedAssistantParentId ?? state.messageOrder.at(-1) ?? null;
    if (!candidateId || !generation)
      throw new V2ControllerError({
        kind: "not-found",
        message: "No assistant message is available to regenerate",
      });
    let user: V2MessageState | undefined = state.messages[candidateId];
    while (user && user.role !== "user") {
      user = user.parentId === null ? undefined : state.messages[user.parentId];
    }
    if (user === undefined || user.source?.type !== "user")
      throw new V2ControllerError({
        kind: "not-found",
        message: "No preceding user message is available to regenerate",
      });
    dispatch({ type: "revert_recovery_staging", userMessageId: user.id });
    try {
      await requireGeneration().operations.revertStage({
        sessionID: client.sessionId,
        messageID: user.id,
        files: true,
      });
      await requireGeneration().operations.revertCommit({ sessionID: client.sessionId });
      await refresh();
      dispatch({ type: "revert_recovery_cleared" });
    } catch (error) {
      await reconcileStagedRevert().catch(() => undefined);
      throw error;
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    if (silenceTimer) clearTimeout(silenceTimer);
    silenceTimer = null;
    for (const timer of postCancelTimers) clearTimeout(timer);
    postCancelTimers.clear();
    removeWakeListeners();
    pipeline.dispose();
    // Retiring the current attempt rejects its readiness with the superseded
    // sentinel; `awaitReady` then finds a disposed runtime and reports it.
    retireAttempt(currentAttempt);
    currentAttempt = null;
    lifecycle.abort();
    prompts.disposeAll();
    listeners.clear();
  }
  installWakeListeners();
  return {
    getState: () => state,
    getProjection: () => projection,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setDesiredSelection: (selection) => {
      selectionGeneration += 1;
      dispatch({ type: "desired_selection_changed", selection, generation: selectionGeneration });
    },
    load: ensureLoaded,
    retry,
    awaitReady,
    refresh,
    reconcileLifecycle,
    resyncAuxiliary,
    reconcileStagedRevert,
    reconcilePendingPrompt,
    awaitPromptAdmission,
    sendMessage,
    regenerate,
    stopComposer,
    cancelQueuedPrompt,
    stopSession,
    compact,
    replyToPermission,
    reconcileAutoApprove,
    replyToForm,
    rejectForm,
    reconcileRuntimeMessageIds: (messageIds) =>
      dispatch({ type: "runtime_messages_reconciled", messageIds }),
    dispose,
  };
}
