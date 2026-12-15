/**
 * Send-outcome attribution (pure).
 *
 * Extracted from the fence so the harness-limited cases (pre-existing error,
 * unrelated later error, missing user message, non-error incomplete) are
 * proven at unit level. The fence effect only maps the result to side effects.
 */

export interface OutcomeRecord {
  /** The user message this submit appended, when the runtime had it. */
  readonly userMessageId: string | null;
  /** Thread length at send: the fallback index floor. */
  readonly messageCountAtSend: number;
}

interface OutcomeMessage {
  readonly id: string;
  readonly role: string;
  readonly status?: { readonly type: string; readonly reason?: string };
}

export type OutcomeAttribution = "pending" | "failed" | "cleared";

function outcomeOf(message: OutcomeMessage | undefined): OutcomeAttribution {
  const status = message?.status;
  if (!status) return "pending";
  if (status.type === "complete") return "cleared";
  if (status.type === "incomplete") {
    // Only an ERROR is a send failure. Cancelled/length ended the turn too, so
    // the record clears rather than staying armed forever.
    return status.reason === "error" ? "failed" : "cleared";
  }
  return "pending";
}

/**
 * Attributes the thread's outcome to the recorded submit.
 *
 * @param record The turn recorded at append time, or null.
 * @param messages Current thread messages.
 * @param running Whether a run is in flight.
 * @returns `pending` (nothing decided), `failed` (this turn errored) or
 *   `cleared` (the turn ended, successfully or not as a failure).
 */
/** Index of the reply attributed to `record`, or -1 when there is none yet. */
function attributedReplyIndex(record: OutcomeRecord, messages: readonly OutcomeMessage[]): number {
  const userIndex =
    record.userMessageId === null
      ? -1
      : messages.findIndex((message) => message.id === record.userMessageId);
  if (userIndex >= 0) {
    // The turn's own reply is the FIRST assistant message after the user one;
    // anything later belongs to another turn.
    return messages.findIndex(
      (message, index) => index > userIndex && message.role === "assistant",
    );
  }
  // Fallback (the runtime had not inserted the user message): only a reply at
  // or after the recorded length can be ours.
  return messages.findIndex(
    (message, index) => index >= record.messageCountAtSend && message.role === "assistant",
  );
}

export function attributeOutcome(
  record: OutcomeRecord | null,
  messages: readonly OutcomeMessage[],
  running: boolean,
): OutcomeAttribution {
  if (record === null || running) return "pending";
  const replyIndex = attributedReplyIndex(record, messages);
  return replyIndex < 0 ? "pending" : outcomeOf(messages[replyIndex]);
}

/**
 * Whether the attributed reply COMPLETED - the only outcome that may clear a
 * stored draft. `attributeOutcome`'s "cleared" also covers cancelled/length
 * endings, which are not confirmed successes.
 *
 * @param record The turn recorded at append time, or null.
 * @param messages Current thread messages.
 * @param running Whether a run is in flight.
 * @returns True only for a completed attributed reply.
 */
export function isConfirmedSuccess(
  record: OutcomeRecord | null,
  messages: readonly OutcomeMessage[],
  running: boolean,
): boolean {
  if (record === null || running) return false;
  const replyIndex = attributedReplyIndex(record, messages);
  return replyIndex >= 0 && messages[replyIndex]?.status?.type === "complete";
}
