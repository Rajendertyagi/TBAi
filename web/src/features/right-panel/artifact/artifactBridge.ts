/**
 * The parent half of the Artifact sandbox bridge: validate, bound, ring-buffer.
 *
 * The sandboxed iframe (opaque origin) posts
 * `{ token, type: "console" | "error", payload }` to the parent. Two checks
 * decide whether a message is really from the CURRENT render of the CURRENT
 * iframe, and neither is an origin check:
 *
 * 1. `event.source === iframe.contentWindow` - the message came from our
 *    iframe's window, not another frame or the app itself;
 * 2. `data.token === the per-render token` - it came from the document we
 *    rendered NOW, not a stale one left behind by a previous srcdoc.
 *
 * The sandbox origin is opaque and reports `"null"` (happy-dom even reports
 * `""`), so checking an origin string would either never match or match every
 * sandboxed document on the page. It is deliberately not checked.
 *
 * Validated messages are bounded twice (the harness slices, the parent
 * re-bounds through the shared text budget - a compromised sandbox can send
 * anything) and kept in a capped ring buffer, so a runaway console loop cannot
 * grow the app's memory.
 */

import { boundText } from "../../../lib/text-budget";
import {
  ARTIFACT_BRIDGE_MAX_ENTRIES,
  ARTIFACT_BRIDGE_MAX_ENTRY_CHARS,
  ARTIFACT_BRIDGE_MAX_STACK_CHARS,
} from "./limits";

/** What the drawer groups entries by: a console call or a thrown error. */
export type ArtifactBridgeEntryType = "console" | "error";

/** Console levels the harness forwards (`console.log` is not forwarded). */
export type ArtifactConsoleLevel = "error" | "warn";

/** One validated message from the sandboxed artifact iframe. */
export interface ArtifactBridgeMessage {
  type: ArtifactBridgeEntryType;
  /** Set for `console` entries only. */
  level: ArtifactConsoleLevel | null;
  text: string;
  stack: string | null;
  line: number | null;
  column: number | null;
}

/** A message as the drawer keeps it: a monotonic sequence number + payload. */
export interface ArtifactBridgeEntry extends ArtifactBridgeMessage {
  seq: number;
}

/** The drawer's bounded log. */
export interface ArtifactBridgeLog {
  /** Kept entries, oldest first; at most the cap. */
  entries: readonly ArtifactBridgeEntry[];
  /** Entries the ring buffer has dropped to stay capped. */
  dropped: number;
}

export const EMPTY_ARTIFACT_BRIDGE_LOG: ArtifactBridgeLog = { entries: [], dropped: 0 };

/** What a message must match to be trusted. */
export interface ArtifactBridgeExpectation {
  /** The iframe's live contentWindow; null while no iframe is mounted. */
  sourceWindow: unknown;
  /** The token embedded in the CURRENT srcdoc; null when nothing renders. */
  token: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A non-negative finite number from an untrusted payload, else null. */
function boundedOrdinal(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** A string through the shared text budget, or null when absent/empty. */
function boundedString(value: unknown, maxChars: number): string | null {
  if (typeof value !== "string" || value === "") return null;
  return boundText(value, { maxChars, maxLines: Number.MAX_SAFE_INTEGER }).text;
}

/**
 * Validate one window `message` event against the current iframe render.
 *
 * @returns The bounded message, or null when the source, token, type or
 *   payload shape is not the bridge contract.
 */
export function parseArtifactBridgeMessage(
  event: { source: unknown; data: unknown },
  expected: ArtifactBridgeExpectation,
): ArtifactBridgeMessage | null {
  if (expected.token === null || expected.sourceWindow === null) return null;
  if (event.source !== expected.sourceWindow) return null;
  if (!isRecord(event.data)) return null;
  if (event.data.token !== expected.token) return null;

  const type = event.data.type;
  if (type !== "console" && type !== "error") return null;
  const payload = event.data.payload;
  if (!isRecord(payload)) return null;
  const text = boundedString(payload.text, ARTIFACT_BRIDGE_MAX_ENTRY_CHARS);
  if (text === null) return null;

  // Console entries name their level; error entries do not have one. An
  // unknown level is a malformed message, not a label to guess.
  let level: ArtifactConsoleLevel | null = null;
  if (type === "console") {
    if (payload.level !== "error" && payload.level !== "warn") return null;
    level = payload.level;
  }

  return {
    type,
    level,
    text,
    stack: boundedString(payload.stack, ARTIFACT_BRIDGE_MAX_STACK_CHARS),
    line: boundedOrdinal(payload.line),
    column: boundedOrdinal(payload.column),
  };
}

/**
 * Append one validated message to the bounded log.
 *
 * Keeps the LAST `maxEntries` entries (a ring buffer by value: the drawer wants
 * the newest output, and the oldest is what a cap must drop).
 */
export function appendArtifactBridgeEntry(
  log: ArtifactBridgeLog,
  message: ArtifactBridgeMessage,
  maxEntries: number = ARTIFACT_BRIDGE_MAX_ENTRIES,
): ArtifactBridgeLog {
  const cap = Math.max(1, Math.floor(maxEntries));
  const seq = (log.entries[log.entries.length - 1]?.seq ?? 0) + 1;
  const entries = [...log.entries, { ...message, seq }];
  if (entries.length <= cap) return { entries, dropped: log.dropped };
  const overflow = entries.length - cap;
  return { entries: entries.slice(overflow), dropped: log.dropped + overflow };
}
