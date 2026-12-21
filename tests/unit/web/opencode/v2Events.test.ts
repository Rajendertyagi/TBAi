import { describe, expect, it } from "bun:test";
import type { PermissionRequest, V2Event } from "@opencode/client";
import {
  createInitialV2ThreadState,
  reduceV2Event,
  reduceV2ThreadState,
} from "@web/features/opencode/v2Events.ts";
import type {
  V2InboxRecord,
  V2MessageState,
  V2SafeError,
  V2ThreadState,
} from "@web/features/opencode/v2Types.ts";

const SESSION_ID = "ses_v2_events_test";
const ASSISTANT_MESSAGE_ID = "msg_assistant_v2_events_test";
const OPTIMISTIC_MESSAGE_ID = "msg_optimistic_v2_events_test";
const INBOX_ID = "inbox_v2_events_test";

const TOKEN_USAGE = {
  input: 10,
  output: 5,
  reasoning: 2,
  cache: { read: 3, write: 1 },
} as const;

const MODEL = {
  providerID: "test-provider",
  modelID: "test-model",
  variant: "fast",
} as const;

const NEXT_MODEL = {
  providerID: "test-provider",
  modelID: "next-model",
} as const;

const SESSION = {
  id: SESSION_ID,
  projectID: "project_v2_events_test",
  cost: 0.25,
  tokens: TOKEN_USAGE,
  agent: "current-agent",
  model: { id: "test-model", providerID: MODEL.providerID, variant: MODEL.variant },
  time: { created: 1, updated: 2 },
  location: { directory: "D:\\workspace\\v2-events-test" },
} as const;

const OPTIMISTIC_MESSAGE = {
  id: OPTIMISTIC_MESSAGE_ID,
  parentId: null,
  role: "user",
  createdAt: 10,
  parts: [
    {
      kind: "text",
      id: "prt_optimistic_v2_events_test",
      order: 0,
      value: "hello",
      status: "complete",
    },
  ],
  source: null,
} as const satisfies V2MessageState;

const INBOX_RECORD = {
  id: INBOX_ID,
  sessionId: SESSION_ID,
  type: "user",
  delivery: "queue",
} as const satisfies V2InboxRecord;

const PERMISSION = {
  id: "permission_v2_events_test",
  sessionID: SESSION_ID,
  action: "bash",
  resources: ["D:\\workspace\\v2-events-test"],
  save: [],
} as const satisfies PermissionRequest;

const RECOVERY_ERROR = {
  kind: "server",
  message: "Revert recovery failed.",
  status: 503,
} as const satisfies V2SafeError;

const LOAD_ERROR = {
  kind: "network",
  message: "History refresh failed.",
} as const satisfies V2SafeError;

function malformedV2Event(event: object): V2Event {
  return Object.assign({} as V2Event, event);
}

function durableEvent<T extends V2Event["type"]>({
  id,
  type,
  aggregateID,
  seq,
  data,
}: {
  readonly id: string;
  readonly type: T;
  readonly aggregateID: string;
  readonly seq: number;
  readonly data: Extract<V2Event, { type: T }>["data"];
}): V2Event {
  return {
    id,
    created: 100 + seq,
    type,
    durable: { aggregateID, seq, version: 1 },
    data,
  } as V2Event;
}

function initialReadyState() {
  let state = createInitialV2ThreadState(SESSION_ID);
  state = reduceV2ThreadState(state, { type: "load_started", reason: "refresh" });
  state = reduceV2ThreadState(state, {
    type: "history_loaded",
    messages: [],
    messageOrder: [],
    pages: 1,
    merge: { held: [], touched: [] },
  });
  state = reduceV2ThreadState(state, { type: "load_completed" });
  state = reduceV2ThreadState(state, { type: "session_hydrated", session: SESSION });
  return state;
}

describe("V2 desired selection generation", () => {
  it("updates desired selection without changing authoritative selection and ignores stale generations", () => {
    const initial = initialReadyState();
    const desired = { model: NEXT_MODEL, agent: "next-agent" } as const;

    const changed = reduceV2ThreadState(initial, {
      type: "desired_selection_changed",
      selection: desired,
      generation: 3,
    });
    const stale = reduceV2ThreadState(changed, {
      type: "desired_selection_changed",
      selection: { model: null, agent: null },
      generation: 2,
    });

    expect(changed.selectionGeneration).toBe(3);
    expect(changed.desiredModel).toEqual(NEXT_MODEL);
    expect(changed.desiredAgent).toBe("next-agent");
    expect(changed.model).toEqual(MODEL);
    expect(changed.agent).toBe("current-agent");
    expect(stale.desiredModel).toEqual(NEXT_MODEL);
    expect(stale.desiredAgent).toBe("next-agent");
    expect(stale.selectionGeneration).toBe(3);
  });
});

describe("V2 tool lifecycle events", () => {
  it("converges input, call, and success events into a completed tool", () => {
    let state = initialReadyState();
    const toolId = "call_v2_lifecycle_success";
    const messageId = "msg_v2_lifecycle_success";
    const events: V2Event[] = [
      durableEvent({
        id: "evt_tool_started",
        type: "session.tool.input.started",
        aggregateID: SESSION_ID,
        seq: 1,
        data: { sessionID: SESSION_ID, assistantMessageID: messageId, id: toolId, name: "shell" },
      }),
      durableEvent({
        id: "evt_tool_delta",
        type: "session.tool.input.delta",
        aggregateID: SESSION_ID,
        seq: 2,
        data: {
          sessionID: SESSION_ID,
          assistantMessageID: messageId,
          id: toolId,
          delta: '{"command":',
        },
      }),
      durableEvent({
        id: "evt_tool_ended",
        type: "session.tool.input.ended",
        aggregateID: SESSION_ID,
        seq: 3,
        data: {
          sessionID: SESSION_ID,
          assistantMessageID: messageId,
          id: toolId,
          text: '{"command":"bun --version"}',
        },
      }),
      durableEvent({
        id: "evt_tool_called",
        type: "session.tool.called",
        aggregateID: SESSION_ID,
        seq: 4,
        data: {
          sessionID: SESSION_ID,
          assistantMessageID: messageId,
          id: toolId,
          input: { command: "bun --version" },
          executed: true,
        },
      }),
      durableEvent({
        id: "evt_tool_progress",
        type: "session.tool.progress",
        aggregateID: SESSION_ID,
        seq: 5,
        data: {
          sessionID: SESSION_ID,
          assistantMessageID: messageId,
          id: toolId,
          metadata: { progress: "running" },
        },
      }),
      durableEvent({
        id: "evt_tool_success",
        type: "session.tool.success",
        aggregateID: SESSION_ID,
        seq: 6,
        data: {
          sessionID: SESSION_ID,
          assistantMessageID: messageId,
          id: toolId,
          content: [{ type: "text", text: "1.4.2" }],
          executed: true,
        },
      }),
    ];
    for (const event of events) {
      state = reduceV2Event(state, event, "observe-and-apply");
    }

    expect(state.messages[messageId]?.parts[0]).toMatchObject({
      kind: "tool",
      input: { command: "bun --version" },
      output: [{ type: "text", text: "1.4.2" }],
      status: "complete",
    });
  });

  it("converges a failed tool event into an error tool part", () => {
    let state = initialReadyState();
    const messageId = "msg_v2_lifecycle_failure";
    const toolId = "call_v2_lifecycle_failure";
    const started = durableEvent({
      id: "evt_tool_failure_started",
      type: "session.tool.input.started",
      aggregateID: SESSION_ID,
      seq: 1,
      data: { sessionID: SESSION_ID, assistantMessageID: messageId, id: toolId, name: "read" },
    });
    const failed = durableEvent({
      id: "evt_tool_failed",
      type: "session.tool.failed",
      aggregateID: SESSION_ID,
      seq: 2,
      data: {
        sessionID: SESSION_ID,
        assistantMessageID: messageId,
        id: toolId,
        error: { type: "tool.execution", message: "File not found" },
        executed: false,
      },
    });

    state = reduceV2Event(state, started, "observe-and-apply");
    state = reduceV2Event(state, failed, "observe-and-apply");

    expect(state.messages[messageId]?.parts[0]).toMatchObject({
      kind: "tool",
      output: { type: "tool.execution", error: "File not found" },
      status: "error",
    });
  });

  it("finalizes text, reasoning, and step parts from official ended events", () => {
    let state = initialReadyState();
    const messageId = "msg_v2_terminal_events";
    const events: V2Event[] = [
      durableEvent({
        id: "evt_text_started",
        type: "session.text.started",
        aggregateID: SESSION_ID,
        seq: 1,
        data: { sessionID: SESSION_ID, assistantMessageID: messageId, ordinal: 0 },
      }),
      durableEvent({
        id: "evt_text_ended",
        type: "session.text.ended",
        aggregateID: SESSION_ID,
        seq: 2,
        data: {
          sessionID: SESSION_ID,
          assistantMessageID: messageId,
          ordinal: 0,
          text: "final text",
        },
      }),
      durableEvent({
        id: "evt_reasoning_started",
        type: "session.reasoning.started",
        aggregateID: SESSION_ID,
        seq: 3,
        data: { sessionID: SESSION_ID, assistantMessageID: messageId, ordinal: 0 },
      }),
      durableEvent({
        id: "evt_reasoning_ended",
        type: "session.reasoning.ended",
        aggregateID: SESSION_ID,
        seq: 4,
        data: {
          sessionID: SESSION_ID,
          assistantMessageID: messageId,
          ordinal: 0,
          text: "final reasoning",
        },
      }),
      durableEvent({
        id: "evt_step_started",
        type: "session.step.started",
        aggregateID: SESSION_ID,
        seq: 5,
        data: {
          sessionID: SESSION_ID,
          assistantMessageID: messageId,
          agent: "build",
          model: { id: "test-model", providerID: "test-provider" },
          started: 1,
        },
      }),
      durableEvent({
        id: "evt_step_ended",
        type: "session.step.ended",
        aggregateID: SESSION_ID,
        seq: 6,
        data: {
          sessionID: SESSION_ID,
          assistantMessageID: messageId,
          finish: "stop",
          cost: 0.25,
          tokens: TOKEN_USAGE,
        },
      }),
    ];
    for (const event of events) {
      state = reduceV2Event(state, event, "observe-and-apply");
    }

    expect(state.messages[messageId]?.parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "text", value: "final text", status: "complete" }),
        expect.objectContaining({
          kind: "reasoning",
          value: "final reasoning",
          status: "complete",
        }),
        expect.objectContaining({ kind: "step", status: "finished" }),
      ]),
    );
    expect(state.usage).toEqual({ cost: 0.25, tokens: TOKEN_USAGE });
  });

  it("marks a failed official step as failed", () => {
    let state = initialReadyState();
    const messageId = "msg_v2_step_failure";
    const started = durableEvent({
      id: "evt_step_failure_started",
      type: "session.step.started",
      aggregateID: SESSION_ID,
      seq: 1,
      data: {
        sessionID: SESSION_ID,
        assistantMessageID: messageId,
        agent: "build",
        model: { id: "test-model", providerID: "test-provider" },
        started: 1,
      },
    });
    const failed = durableEvent({
      id: "evt_step_failure",
      type: "session.step.failed",
      aggregateID: SESSION_ID,
      seq: 2,
      data: {
        sessionID: SESSION_ID,
        assistantMessageID: messageId,
        error: { type: "provider.error", message: "Step failed" },
      },
    });
    state = reduceV2Event(state, started, "observe-and-apply");
    state = reduceV2Event(state, failed, "observe-and-apply");
    expect(state.messages[messageId]?.parts[0]).toMatchObject({ kind: "step", status: "error" });
  });
});

describe("V2 public event identity", () => {
  it("records observe-only identity, applies that event once, and skips its duplicate", () => {
    const initial = initialReadyState();
    const event = durableEvent({
      id: "evt_model_selected",
      type: "session.model.selected",
      aggregateID: SESSION_ID,
      seq: 8,
      data: { sessionID: SESSION_ID, model: { id: "next-model", providerID: "test-provider" } },
    });

    const observed = reduceV2Event(initial, event, "observe-only");
    expect(observed.model).toEqual(MODEL);
    expect(observed.eventIdentity.recentObservedEventIds).toEqual(["evt_model_selected"]);
    expect(observed.eventIdentity.recentAppliedEventIds).toEqual([]);

    const applied = reduceV2Event(observed, event, "observe-and-apply");
    expect(applied.model).toEqual(NEXT_MODEL);
    expect(applied.eventIdentity.recentAppliedEventIds).toEqual(["evt_model_selected"]);
    expect(applied.eventIdentity.durableSequenceByAggregate[SESSION_ID]).toBe(8);

    const duplicate = reduceV2Event(applied, event, "observe-and-apply");
    expect(duplicate.eventIdentity.recentObservedEventIds).toEqual(["evt_model_selected"]);
    expect(duplicate.eventIdentity.recentAppliedEventIds).toEqual(["evt_model_selected"]);
  });

  it("rejects a new event whose durable sequence is not newer than the aggregate high-water mark", () => {
    const first = durableEvent({
      id: "evt_agent_first",
      type: "session.agent.selected",
      aggregateID: SESSION_ID,
      seq: 4,
      data: { sessionID: SESSION_ID, agent: "first-agent" },
    });
    const stale = durableEvent({
      id: "evt_agent_stale",
      type: "session.agent.selected",
      aggregateID: SESSION_ID,
      seq: 4,
      data: { sessionID: SESSION_ID, agent: "stale-agent" },
    });
    const initial = initialReadyState();
    const afterFirst = reduceV2Event(initial, first, "observe-and-apply");
    const afterStale = reduceV2Event(afterFirst, stale, "observe-and-apply");

    expect(afterStale.agent).toBe("first-agent");
    expect(afterStale.eventIdentity.durableSequenceByAggregate[SESSION_ID]).toBe(4);
    expect(afterStale.eventIdentity.recentObservedEventIds).toEqual(["evt_agent_first"]);
    expect(afterStale.diagnosticCount).toBeGreaterThan(afterFirst.diagnosticCount);
  });
});

describe("V2 replay-only event exclusion", () => {
  it("does not project replay-only usage or content events or give them public identity", () => {
    const initial = initialReadyState();
    const usageRecorded = malformedV2Event({
      id: "evt_replay_usage",
      created: 20,
      type: "session.usage.recorded",
      durable: { aggregateID: SESSION_ID, seq: 9, version: 1 },
      data: { sessionID: SESSION_ID, source: "title", cost: 99, tokens: TOKEN_USAGE },
    });
    const contentUpdated = malformedV2Event({
      id: "evt_replay_content",
      created: 21,
      type: "session.message.content.updated",
      durable: { aggregateID: SESSION_ID, seq: 10, version: 1 },
      data: { sessionID: SESSION_ID, messageID: ASSISTANT_MESSAGE_ID, content: [] },
    });

    const afterUsage = reduceV2Event(initial, usageRecorded, "observe-and-apply");
    const afterContent = reduceV2Event(afterUsage, contentUpdated, "observe-and-apply");

    expect(afterContent.usage).toEqual({ cost: SESSION.cost, tokens: SESSION.tokens });
    expect(afterContent.messages).toEqual({});
    expect(afterContent.messageOrder).toEqual([]);
    expect(afterContent.eventIdentity.recentObservedEventIds).toEqual([]);
    expect(afterContent.eventIdentity.recentAppliedEventIds).toEqual([]);
    expect(afterContent.diagnosticCount).toBe(2);
  });
});

describe("V2 load state transitions", () => {
  it("moves loading to ready, and the execution stays idle", () => {
    const initial = createInitialV2ThreadState(SESSION_ID);
    const loading = reduceV2ThreadState(initial, { type: "load_started", reason: "refresh" });
    const ready = reduceV2ThreadState(loading, { type: "load_completed" });

    expect(loading.load).toEqual({ type: "loading" });
    expect(ready.load).toEqual({ type: "ready" });
    expect(ready.execution).toEqual({ type: "idle" });
  });

  it("moves a failed authoritative refresh to a sanitized load error", () => {
    const loading = reduceV2ThreadState(createInitialV2ThreadState(SESSION_ID), {
      type: "load_started",
      reason: "refresh",
    });
    const failed = reduceV2ThreadState(loading, { type: "load_failed", error: LOAD_ERROR });

    expect(failed.load).toEqual({ type: "error", error: LOAD_ERROR });
    expect(failed.execution).toEqual({ type: "idle" });
  });
});

describe("V2 revert recovery transitions", () => {
  it("moves staged through clearing to cleared while blocking execution and then restoring idle", () => {
    const stagedEvent = durableEvent({
      id: "evt_revert_staged",
      type: "session.revert.staged",
      aggregateID: SESSION_ID,
      seq: 12,
      data: { sessionID: SESSION_ID, revert: { messageID: OPTIMISTIC_MESSAGE_ID } },
    });
    const staged = reduceV2Event(
      createInitialV2ThreadState(SESSION_ID),
      stagedEvent,
      "observe-and-apply",
    );
    const clearing = reduceV2ThreadState(staged, {
      type: "revert_recovery_clearing",
      userMessageId: OPTIMISTIC_MESSAGE_ID,
    });
    const cleared = reduceV2ThreadState(clearing, { type: "revert_recovery_cleared" });

    expect(staged.revertRecovery).toEqual({ type: "staging" });
    expect(staged.execution).toEqual({
      type: "reverting",
      userMessageId: OPTIMISTIC_MESSAGE_ID,
    });
    expect(clearing.revertRecovery).toEqual({ type: "clearing" });
    expect(clearing.execution).toEqual({
      type: "reverting",
      userMessageId: OPTIMISTIC_MESSAGE_ID,
    });
    expect(cleared.revertRecovery).toEqual({ type: "none" });
    expect(cleared.execution).toEqual({ type: "idle" });
  });

  it("moves failed clearing to blocked recovery and a sanitized execution error", () => {
    const clearing = reduceV2ThreadState(createInitialV2ThreadState(SESSION_ID), {
      type: "revert_recovery_clearing",
      userMessageId: OPTIMISTIC_MESSAGE_ID,
    });
    const failed = reduceV2ThreadState(clearing, {
      type: "revert_recovery_failed",
      userMessageId: OPTIMISTIC_MESSAGE_ID,
      error: RECOVERY_ERROR,
    });

    expect(failed.revertRecovery).toEqual({ type: "blocked", error: RECOVERY_ERROR });
    expect(failed.execution).toEqual({
      type: "error",
      userMessageId: OPTIMISTIC_MESSAGE_ID,
      assistantMessageId: null,
      error: RECOVERY_ERROR,
    });
  });
});

describe("V2 prompt submission and inbox recording", () => {
  it("inserts an optimistic message without conflating admission into execution state", () => {
    const submitting = reduceV2ThreadState(createInitialV2ThreadState(SESSION_ID), {
      type: "prompt_submitting",
      message: OPTIMISTIC_MESSAGE,
    });

    expect(submitting.messages[OPTIMISTIC_MESSAGE_ID]).toEqual(OPTIMISTIC_MESSAGE);
    expect(submitting.messageOrder).toEqual([OPTIMISTIC_MESSAGE_ID]);
    expect(submitting.optimisticMessageIds).toEqual([OPTIMISTIC_MESSAGE_ID]);
    // Admission/submission lifecycle is owned by PromptsInFlight, not execution state.
    expect(submitting.execution).toEqual({ type: "idle" });
  });

  it("records inbox enqueue events idempotently without regressing terminal execution state", () => {
    const submitting = reduceV2ThreadState(createInitialV2ThreadState(SESSION_ID), {
      type: "prompt_submitting",
      message: OPTIMISTIC_MESSAGE,
    });
    const enqueuedEvent = durableEvent({
      id: "evt_inbox_enqueued",
      type: "session.inbox.enqueued",
      aggregateID: SESSION_ID,
      seq: 14,
      data: {
        sessionID: SESSION_ID,
        inboxID: INBOX_ID,
        item: { type: "user", delivery: "queue", payload: { text: "hello" } },
      },
    });
    const terminalEvent = durableEvent({
      id: "evt_execution_succeeded",
      type: "session.execution.succeeded",
      aggregateID: SESSION_ID,
      seq: 15,
      data: { sessionID: SESSION_ID },
    });

    const enqueued = reduceV2Event(submitting, enqueuedEvent, "observe-and-apply");
    const duplicate = reduceV2Event(enqueued, enqueuedEvent, "observe-and-apply");
    const terminal = reduceV2Event(duplicate, terminalEvent, "observe-and-apply");

    expect(enqueued.inboxById[INBOX_ID]).toEqual(INBOX_RECORD);
    expect(duplicate.inboxById).toEqual(enqueued.inboxById);
    expect(terminal.execution).toEqual({ type: "idle" });
    expect(terminal.inboxById[INBOX_ID]).toEqual(INBOX_RECORD);
  });
});

describe("V2 pending-set reconciliation", () => {
  /** A state holding one pending permission, as a live event would leave it. */
  function withPermission() {
    return reduceV2Event(
      initialReadyState(),
      {
        id: "evt_permission_asked",
        created: 30,
        type: "permission.asked",
        data: PERMISSION,
      } as V2Event,
      "observe-and-apply",
    );
  }

  it("keeps a permission that was asked after the read started", () => {
    const state = withPermission();
    // `held` is empty because the permission did not exist when the read
    // started. The server's answer cannot speak for it, so it is kept.
    const next = reduceV2ThreadState(state, {
      type: "permissions_hydrated",
      requests: [],
      held: [],
    });

    expect(next.permissions).toEqual([PERMISSION]);
    expect(next.auxiliary.permissions).toBe("current");
    expect(next.eventIdentity.recentAppliedEventIds).toEqual(["evt_permission_asked"]);
  });

  it("removes a permission a successful read no longer lists", () => {
    const state = withPermission();
    // Held, absent from the answer: answering or cancelling it settled it.
    const next = reduceV2ThreadState(state, {
      type: "permissions_hydrated",
      requests: [],
      held: [PERMISSION.id],
    });

    expect(next.permissions).toEqual([]);
    expect(next.auxiliary.permissions).toBe("current");
  });

  it("preserves the last known permissions when the read fails", () => {
    const state = withPermission();
    // PASSING `null`, not `[]`: a failed read is not an empty answer.
    const next = reduceV2ThreadState(state, {
      type: "permissions_hydrated",
      requests: null,
      held: [PERMISSION.id],
    });

    expect(next.permissions).toEqual([PERMISSION]);
    expect(next.auxiliary.permissions).toBe("unavailable");
  });

  it("tracks availability per kind", () => {
    const failedInboxAndForms = reduceV2ThreadState(
      reduceV2ThreadState(withPermission(), {
        type: "inbox_hydrated",
        records: null,
        held: [],
      }),
      { type: "forms_hydrated", forms: null, held: [] },
    );
    const formsRead = reduceV2ThreadState(failedInboxAndForms, {
      type: "forms_hydrated",
      forms: [],
      held: [],
    });

    expect(formsRead.auxiliary).toEqual({
      inbox: "unavailable",
      permissions: "unavailable",
      forms: "current",
    });
  });

  it("keeps the same state when a successful read changes nothing", () => {
    // A first successful read establishes availability...
    const primed = reduceV2ThreadState(withPermission(), {
      type: "permissions_hydrated",
      requests: [PERMISSION],
      held: [],
    });
    // ...so the next identical read is a true no-op.
    const next = reduceV2ThreadState(primed, {
      type: "permissions_hydrated",
      requests: [PERMISSION],
      held: [PERMISSION.id],
    });

    // Identity, not equality: a re-sync that finds nothing new must not hand
    // the runtime a new state object, or every poll re-renders the transcript.
    expect(next).toBe(primed);
  });
});

/**
 * Session archive state.
 *
 * `session.archived` / `session.unarchived` are the 2.1 line's additions. The
 * server reports the archive as `SessionInfo.time.archived` (a timestamp), the
 * same field hydration carries, so the events update that ONE field instead of
 * a parallel flag that a reload could contradict.
 */
describe("V2 session archive", () => {
  it("records the server's archive timestamp and does not count the event as a diagnostic", () => {
    const event = durableEvent({
      id: "evt_session_archived",
      type: "session.archived",
      aggregateID: SESSION_ID,
      seq: 30,
      data: { sessionID: SESSION_ID },
    });

    const reduced = reduceV2Event(initialReadyState(), event, "observe-and-apply");

    // `durableEvent` stamps `created = 100 + seq`, so this is the server's own
    // archive time rather than "roughly now".
    expect(reduced.session?.time.archived).toBe(130);
    // The rest of the session is untouched: an archive is a listing fact, not
    // a replacement of the session.
    expect(reduced.session?.id).toBe(SESSION_ID);
    expect(reduced.session?.time.created).toBe(SESSION.time.created);
    expect(reduced.session?.time.updated).toBe(SESSION.time.updated);
    // A known event is applied, not counted as one the runtime ignored.
    expect(reduced.diagnosticCount).toBe(0);
  });

  it("clears the archive timestamp on unarchived", () => {
    const archived = reduceV2Event(
      initialReadyState(),
      durableEvent({
        id: "evt_session_archived_first",
        type: "session.archived",
        aggregateID: SESSION_ID,
        seq: 31,
        data: { sessionID: SESSION_ID },
      }),
      "observe-and-apply",
    );

    const unarchived = reduceV2Event(
      archived,
      durableEvent({
        id: "evt_session_unarchived",
        type: "session.unarchived",
        aggregateID: SESSION_ID,
        seq: 32,
        data: { sessionID: SESSION_ID },
      }),
      "observe-and-apply",
    );

    expect(unarchived.session?.time.archived).toBeUndefined();
    expect("archived" in (unarchived.session?.time ?? {})).toBe(false);
    expect(unarchived.session?.time.updated).toBe(SESSION.time.updated);
    expect(unarchived.diagnosticCount).toBe(0);
  });

  it("does nothing before the session is hydrated, and the hydration snapshot then carries the archive", () => {
    // An archive can arrive before the first `session.get` resolves. There is
    // no session to attach it to yet, and the snapshot that follows is the
    // server's own answer, including `time.archived` - so nothing is lost.
    const reduced = reduceV2Event(
      createInitialV2ThreadState(SESSION_ID),
      durableEvent({
        id: "evt_session_archived_early",
        type: "session.archived",
        aggregateID: SESSION_ID,
        seq: 33,
        data: { sessionID: SESSION_ID },
      }),
      "observe-and-apply",
    );

    expect(reduced.session).toBeNull();

    const hydrated = reduceV2ThreadState(reduced, {
      type: "session_hydrated",
      session: { ...SESSION, time: { ...SESSION.time, archived: 500 } },
    });
    expect(hydrated.session?.time.archived).toBe(500);
  });

  it("ignores an archive for a different session", () => {
    const reduced = reduceV2Event(
      initialReadyState(),
      durableEvent({
        id: "evt_session_archived_other",
        type: "session.archived",
        aggregateID: "ses_other",
        seq: 34,
        data: { sessionID: "ses_other" },
      }),
      "observe-and-apply",
    );

    expect(reduced.session?.time.archived).toBeUndefined();
    expect(reduced.diagnosticCount).toBe(1);
  });
});

describe("V2 unknown events", () => {
  it("changes no domain state, records a bounded diagnostic, and creates no identity entry", () => {
    const initial = initialReadyState();
    const unknown = malformedV2Event({
      id: "evt_unknown_future",
      created: 40,
      type: "session.future.event",
      data: { sessionID: SESSION_ID, assistantMessageID: ASSISTANT_MESSAGE_ID },
    });

    const reduced = reduceV2Event(initial, unknown, "observe-and-apply");

    expect(reduced.messages).toEqual(initial.messages);
    expect(reduced.messageOrder).toEqual(initial.messageOrder);
    expect(reduced.execution).toEqual(initial.execution);
    expect(reduced.usage).toEqual(initial.usage);
    expect(reduced.eventIdentity.recentObservedEventIds).toEqual([]);
    expect(reduced.eventIdentity.recentAppliedEventIds).toEqual([]);
    expect(reduced.diagnosticCount).toBe(1);
  });
});

/**
 * Tool-part timing, so assistant-ui's own `useToolCallElapsed` has a clock to
 * read on the Code surface.
 *
 * The Code runtime is an external-store runtime, which records no timing of its
 * own, so without this the duration badge renders nothing here while working
 * on the Direct surface. The values are the SERVER's: `durableEvent` sets
 * `created = 100 + seq`, so every expectation below is an exact epoch value
 * rather than "roughly now" — a timing test that cannot assert exact numbers is
 * not testing timing.
 */
describe("V2 tool timing", () => {
  const MESSAGE = "msg_tool_timing";
  const TOOL = "call_tool_timing";

  /** The projected tool part for TOOL, or undefined when absent. */
  function toolPart(state: ReturnType<typeof initialReadyState>) {
    const part = state.messages[MESSAGE]?.parts[0];
    return part?.kind === "tool" ? part : undefined;
  }

  it("stamps the start from input.started, the first event for a tool part", () => {
    const state = reduceV2Event(
      initialReadyState(),
      durableEvent({
        id: "evt_timing_started",
        type: "session.tool.input.started",
        aggregateID: SESSION_ID,
        seq: 1,
        data: { sessionID: SESSION_ID, assistantMessageID: MESSAGE, id: TOOL, name: "shell" },
      }),
      "observe-and-apply",
    );
    // seq 1 -> created 101.
    expect(toolPart(state)?.timing).toEqual({ startedAt: 101 });
  });

  it("settles completedAt on success and keeps the start it already had", () => {
    let state = initialReadyState();
    state = reduceV2Event(
      state,
      durableEvent({
        id: "evt_timing_start",
        type: "session.tool.input.started",
        aggregateID: SESSION_ID,
        seq: 1,
        data: { sessionID: SESSION_ID, assistantMessageID: MESSAGE, id: TOOL, name: "shell" },
      }),
      "observe-and-apply",
    );
    state = reduceV2Event(
      state,
      durableEvent({
        id: "evt_timing_success",
        type: "session.tool.success",
        aggregateID: SESSION_ID,
        seq: 4,
        data: {
          sessionID: SESSION_ID,
          assistantMessageID: MESSAGE,
          id: TOOL,
          content: [{ type: "text", text: "done" }],
          executed: true,
        },
      }),
      "observe-and-apply",
    );
    // seq 4 -> created 104, and the start is untouched: the number a reader
    // watched tick is the number the card settles on.
    expect(toolPart(state)?.timing).toEqual({ startedAt: 101, completedAt: 104 });
  });

  it("settles on failure too, because a failed call also ended", () => {
    let state = initialReadyState();
    state = reduceV2Event(
      state,
      durableEvent({
        id: "evt_timing_fail_start",
        type: "session.tool.input.started",
        aggregateID: SESSION_ID,
        seq: 1,
        data: { sessionID: SESSION_ID, assistantMessageID: MESSAGE, id: TOOL, name: "shell" },
      }),
      "observe-and-apply",
    );
    state = reduceV2Event(
      state,
      durableEvent({
        id: "evt_timing_failed",
        type: "session.tool.failed",
        aggregateID: SESSION_ID,
        seq: 2,
        data: {
          sessionID: SESSION_ID,
          assistantMessageID: MESSAGE,
          id: TOOL,
          error: { type: "ToolError", message: "boom" },
          executed: true,
        },
      }),
      "observe-and-apply",
    );
    expect(toolPart(state)?.timing).toEqual({ startedAt: 101, completedAt: 102 });
  });

  it("records no duration for a call whose start was never observed", () => {
    // A reload landing mid-run, or a dropped event. Inventing a start here
    // would produce a duration measured from an origin nobody recorded, so the
    // part keeps no timing and the badge renders nothing.
    const state = reduceV2Event(
      initialReadyState(),
      durableEvent({
        id: "evt_timing_orphan_success",
        type: "session.tool.success",
        aggregateID: SESSION_ID,
        seq: 9,
        data: {
          sessionID: SESSION_ID,
          assistantMessageID: MESSAGE,
          id: TOOL,
          content: [{ type: "text", text: "done" }],
          executed: true,
        },
      }),
      "observe-and-apply",
    );
    expect(toolPart(state)?.timing).toBeUndefined();
  });

  it("leaves timing alone across the intermediate events", () => {
    // `input.delta`, `input.ended`, `called` and `progress` all describe a call
    // still in flight, so none of them may move the clock.
    let state = initialReadyState();
    state = reduceV2Event(
      state,
      durableEvent({
        id: "evt_timing_s",
        type: "session.tool.input.started",
        aggregateID: SESSION_ID,
        seq: 1,
        data: { sessionID: SESSION_ID, assistantMessageID: MESSAGE, id: TOOL, name: "shell" },
      }),
      "observe-and-apply",
    );
    for (const event of [
      durableEvent({
        id: "evt_timing_d",
        type: "session.tool.input.delta",
        aggregateID: SESSION_ID,
        seq: 2,
        data: { sessionID: SESSION_ID, assistantMessageID: MESSAGE, id: TOOL, delta: "{" },
      }),
      durableEvent({
        id: "evt_timing_c",
        type: "session.tool.called",
        aggregateID: SESSION_ID,
        seq: 3,
        data: {
          sessionID: SESSION_ID,
          assistantMessageID: MESSAGE,
          id: TOOL,
          input: { command: "bun" },
          executed: false,
        },
      }),
    ]) {
      state = reduceV2Event(state, event, "observe-and-apply");
      expect(toolPart(state)?.timing).toEqual({ startedAt: 101 });
    }
  });
});

describe("activity_probed / execution_reconciled (stale-running recovery)", () => {
  const runningState = () => {
    const base = createInitialV2ThreadState(SESSION_ID);
    return {
      ...base,
      activity: "running" as const,
      retry: {
        attempt: 1,
        next: 12345,
        error: { kind: "network" as const, message: "retrying" },
      },
      execution: {
        type: "streaming" as const,
        userMessageId: "user-1",
        inboxId: "inbox-1",
        assistantMessageId: ASSISTANT_MESSAGE_ID,
      },
      messages: {
        [ASSISTANT_MESSAGE_ID]: {
          id: ASSISTANT_MESSAGE_ID,
          parentId: "user-1",
          role: "assistant" as const,
          createdAt: 10,
          parts: [
            {
              kind: "text" as const,
              id: "prt_1",
              order: 0,
              value: "partial",
              status: "streaming" as const,
            },
          ],
          source: null,
        },
      },
      messageOrder: [ASSISTANT_MESSAGE_ID],
    };
  };

  it("ignores an unknown probe (keeps current state, never wipes)", () => {
    const state = runningState();
    const next = reduceV2ThreadState(state, {
      type: "activity_probed",
      activity: "unknown",
      revision: state.activityRevision,
    });
    expect(next).toBe(state);
  });

  it("ignores a stale-revision probe", () => {
    const state = runningState();
    const next = reduceV2ThreadState(state, {
      type: "activity_probed",
      activity: "not-running",
      revision: state.activityRevision + 5,
    });
    expect(next).toBe(state);
  });

  it("running probe establishes activity and bumps revision, execution untouched", () => {
    const state = { ...runningState(), activity: "unknown" as const };
    const next = reduceV2ThreadState(state, {
      type: "activity_probed",
      activity: "running",
      revision: state.activityRevision,
    });
    expect(next.activity).toBe("running");
    expect(next.activityRevision).toBe(state.activityRevision + 1);
    expect(next.execution).toEqual(state.execution);
  });

  it("not-running probe records activity without settling execution", () => {
    const state = runningState();
    const next = reduceV2ThreadState(state, {
      type: "activity_probed",
      activity: "not-running",
      revision: state.activityRevision,
    });
    expect(next.activity).toBe("not-running");
    expect(next.execution).toEqual(state.execution);
  });

  it("execution_reconciled idle clears execution, activity, and retry", () => {
    const state = runningState();
    const next = reduceV2ThreadState(state, {
      type: "execution_reconciled",
      outcome: "idle",
      assistantMessageId: null,
    });
    expect(next.execution).toEqual({ type: "idle" });
    expect(next.activity).toBe("not-running");
    expect(next.retry).toBeNull();
  });

  it("execution_reconciled interrupted maps error state and marks the message", () => {
    const state = runningState();
    const error: V2SafeError = { kind: "unknown", message: "ended without completing" };
    const next = reduceV2ThreadState(state, {
      type: "execution_reconciled",
      outcome: "interrupted",
      assistantMessageId: ASSISTANT_MESSAGE_ID,
      error,
    });
    expect(next.activity).toBe("unknown");
    expect(next.execution).toEqual({
      type: "error",
      userMessageId: "user-1",
      assistantMessageId: ASSISTANT_MESSAGE_ID,
      error,
    });
    expect(next.messages[ASSISTANT_MESSAGE_ID]?.error).toEqual(error);
  });

  it("execution_reconciled interrupted uses a default error when none is given", () => {
    const state = runningState();
    const next = reduceV2ThreadState(state, {
      type: "execution_reconciled",
      outcome: "interrupted",
      assistantMessageId: ASSISTANT_MESSAGE_ID,
    });
    expect(next.execution.type).toBe("error");
    if (next.execution.type === "error") {
      expect(next.execution.error.kind).toBe("unknown");
      expect(next.execution.error.message).toBe("OpenCode V2 execution was interrupted");
    }
    // The message gets the same mapped error.
    expect(next.messages[ASSISTANT_MESSAGE_ID]?.error).toEqual(
      expect.objectContaining({ message: "OpenCode V2 execution was interrupted" }),
    );
  });

  it("execution_reconciled preserves a terminal error execution", () => {
    const state = runningState();
    const terminal: V2ThreadState = {
      ...state,
      execution: {
        type: "error",
        userMessageId: "user-1",
        assistantMessageId: ASSISTANT_MESSAGE_ID,
        error: { kind: "server", message: "the real failure" },
      },
    };
    const next = reduceV2ThreadState(terminal, {
      type: "execution_reconciled",
      outcome: "idle",
      assistantMessageId: null,
    });
    expect(next.execution).toEqual(terminal.execution);
    expect(next.activity).toBe("not-running");
  });

  it("execution_reconciled does not overwrite an existing message error", () => {
    const state = runningState();
    const withError: V2ThreadState = {
      ...state,
      messages: {
        ...state.messages,
        [ASSISTANT_MESSAGE_ID]: {
          ...state.messages[ASSISTANT_MESSAGE_ID],
          error: { message: "specific server error", type: "server" },
        },
      },
    };
    const next = reduceV2ThreadState(withError, {
      type: "execution_reconciled",
      outcome: "interrupted",
      assistantMessageId: ASSISTANT_MESSAGE_ID,
      error: { kind: "unknown", message: "generic reconcile error" },
    });
    expect(next.messages[ASSISTANT_MESSAGE_ID]?.error).toEqual({
      message: "specific server error",
      type: "server",
    });
  });

  it("execution_reconciled idle does not clobber a reverting execution", () => {
    const state = runningState();
    const reverting: V2ThreadState = {
      ...state,
      execution: { type: "reverting", userMessageId: "user-1" },
    };
    const next = reduceV2ThreadState(reverting, {
      type: "execution_reconciled",
      outcome: "idle",
      assistantMessageId: null,
    });
    expect(next.execution).toEqual({ type: "reverting", userMessageId: "user-1" });
  });
});

/**
 * A replayed event is historical evidence: it can still write transcript
 * content, but it must never say anything about the CURRENT process.
 *
 * The retry case was the first one, and it is the template for the rest: a
 * durable record proves an attempt happened, not that a wait is still counting
 * down. The same sentence is true of "running": `session.execution.started`
 * from a replay proves a run began once, not that one is running now; a
 * `session.step.started` proves a step existed, not that it is streaming. A
 * dead turn must not be resurrected by history arriving after it.
 */
describe("V2 replayed events never move live runtime state", () => {
  function replayed(state: V2ThreadState, event: V2Event): V2ThreadState {
    return reduceV2Event(state, event, "observe-and-apply", true);
  }

  /** A state holding a live retry at attempt 2, revision 1. */
  function retrying(): V2ThreadState {
    return reduceV2Event(
      initialReadyState(),
      durableEvent({
        id: "evt_replay_seed_retry",
        type: "session.retry.scheduled",
        aggregateID: SESSION_ID,
        seq: 40,
        data: {
          sessionID: SESSION_ID,
          assistantMessageID: ASSISTANT_MESSAGE_ID,
          attempt: 2,
          at: 1_700_000_000_000,
          error: { type: "provider", message: "overloaded", status: 503 },
        },
      }),
      "observe-and-apply",
    );
  }

  it("does not let a replayed execution.started establish a run", () => {
    const state = initialReadyState();
    const next = replayed(
      state,
      durableEvent({
        id: "evt_replay_exec_started",
        type: "session.execution.started",
        aggregateID: SESSION_ID,
        seq: 41,
        data: { sessionID: SESSION_ID },
      }),
    );

    expect(next.activity).toBe("unknown");
    expect(next.activityRevision).toBe(state.activityRevision);
    expect(next.execution).toEqual({ type: "idle" });
  });

  it("applies the same execution.started event live (control)", () => {
    const next = reduceV2Event(
      initialReadyState(),
      durableEvent({
        id: "evt_live_exec_started",
        type: "session.execution.started",
        aggregateID: SESSION_ID,
        seq: 42,
        data: { sessionID: SESSION_ID },
      }),
      "observe-and-apply",
    );

    expect(next.activity).toBe("running");
    expect(next.execution.type).toBe("executing");
  });

  it("does not let a replayed status event establish activity or a wait", () => {
    const state = initialReadyState();
    const busy = replayed(
      state,
      durableEvent({
        id: "evt_replay_status_busy",
        type: "session.status",
        aggregateID: SESSION_ID,
        seq: 43,
        data: { sessionID: SESSION_ID, status: { type: "busy" } },
      }),
    );
    const retry = replayed(
      state,
      durableEvent({
        id: "evt_replay_status_retry",
        type: "session.status",
        aggregateID: SESSION_ID,
        seq: 44,
        data: {
          sessionID: SESSION_ID,
          status: { type: "retry", attempt: 3, message: "limited", next: 1_700_000_000_000 },
        },
      }),
    );

    expect(busy.activity).toBe("unknown");
    expect(busy.activityRevision).toBe(state.activityRevision);
    expect(retry.retry).toBeNull();
    expect(retry.activityRevision).toBe(state.activityRevision);
  });

  it("writes a replayed step part without marking activity running or clearing a live retry", () => {
    const state = retrying();
    const next = replayed(
      state,
      durableEvent({
        id: "evt_replay_step_started",
        type: "session.step.started",
        aggregateID: SESSION_ID,
        seq: 45,
        data: {
          sessionID: SESSION_ID,
          assistantMessageID: ASSISTANT_MESSAGE_ID,
          agent: "build",
          model: { id: "test-model", providerID: "test-provider" },
          started: 1,
        },
      }),
    );

    // The transcript part is content, so it is written...
    expect(next.messages[ASSISTANT_MESSAGE_ID]?.parts.some((part) => part.kind === "step")).toBe(
      true,
    );
    // ...but the wait and the activity are the live process's, and are untouched.
    expect(next.retry).toEqual(state.retry);
    expect(next.activity).toBe(state.activity);
    expect(next.activityRevision).toBe(state.activityRevision);
    expect(next.execution).toEqual(state.execution);
  });

  it("does not let a replayed idle clear a live retry", () => {
    const state = retrying();
    const next = replayed(
      state,
      durableEvent({
        id: "evt_replay_idle",
        type: "session.idle",
        aggregateID: SESSION_ID,
        seq: 46,
        data: { sessionID: SESSION_ID },
      }),
    );

    expect(next.retry).toEqual(state.retry);
    expect(next.activity).toBe(state.activity);
    expect(next.activityRevision).toBe(state.activityRevision);
  });
});
