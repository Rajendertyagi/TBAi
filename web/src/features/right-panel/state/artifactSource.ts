/**
 * Artifact source resolution: from an `ArtifactRef` back to the code that
 * produced it.
 *
 * The source is never copied into a store - the ref is the identity and this
 * module re-reads the conversation that owns it:
 *
 * - while the originating chat is mounted, its live message cache answers
 *   (published through {@link publishLiveConversationSource});
 * - otherwise the existing messages API answers
 *   (`GET /api/conversations/:id/messages`), never an ad-hoc fetch.
 *
 * A fence is located by parsing the stored message text with
 * {@link parseFencedBlocks} - the same ordinal the markdown renderer assigns
 * while drawing the fence (see `artifactIdentity.tsx`). Every failure is
 * explicit: `unavailable` names a ref that no longer resolves, `error` names a
 * read that failed. Nothing here guesses a scope, mutates chat state, or logs
 * message content.
 */

import { ApiError, apiJson } from "../../../lib/api";
import { logger } from "../../../lib/logger";
import type { ArtifactRef } from "./rightPanelStore";

/* ── the result contract ─────────────────────────────────────────────────── */

/**
 * What an artifact source can render as. `code` is the plain-text fallback.
 *
 * `tsx`/`jsx` route to the React sandbox (transpiled by the backend); plain
 * `ts`/`js` deliberately stay `code` - they are not a component module.
 */
export type ArtifactKind =
  | "html"
  | "svg"
  | "markdown"
  | "json"
  | "mermaid"
  | "tsx"
  | "jsx"
  | "code";

/**
 * Why a ref does not resolve. Each reason distinguishes one missing entity, so
 * the UI can say which half of the ref is stale instead of a generic failure:
 *
 * - `conversation_missing`: the conversation itself is gone (HTTP 404).
 * - `message_missing`: the conversation exists but has no such message id.
 * - `part_missing`: the message has no part at the ref's part index (or the
 *   part id is malformed).
 * - `fence_out_of_range`: the part is text but has no fenced block at the
 *   ref's fence index.
 * - `non_text_part`: the indexed part exists but is not a text part.
 */
export type ArtifactUnavailableReason =
  | "conversation_missing"
  | "message_missing"
  | "part_missing"
  | "fence_out_of_range"
  | "non_text_part";

/** Why reading the source failed (as opposed to the ref being stale). */
export type ArtifactErrorReason = "fetch_failed" | "invalid_response";

export type ArtifactSourceResult =
  | {
      status: "ok";
      kind: ArtifactKind;
      /** The fence info string's first word, lowercased ("" when absent). */
      language: string;
      /** The fenced block's body, exactly as stored. */
      source: string;
      /**
       * The owning text part is still arriving (live runtime only). Present
       * only when true: a stored or settled part carries no flag.
       */
      streaming?: boolean;
    }
  | { status: "unavailable"; reason: ArtifactUnavailableReason }
  | { status: "error"; reason: ArtifactErrorReason };

/* ── fence indexing (one helper for identity and resolution) ────────────── */

export interface FencedBlock {
  /** 0-based ordinal among the text's fenced blocks, in document order. */
  index: number;
  /** First word of the info string, lowercased; "" when the fence is bare. */
  language: string;
  /** The full info string as authored (trimmed). */
  info: string;
  /** The fence body without its opening/closing lines, "\n"-joined. */
  source: string;
}

/** An opening fence: up to 3 spaces, 3+ backticks or tildes, then the info. */
const FENCE_OPEN = /^( {0,3})(`{3,}|~{3,})(.*)$/;
/** A closing fence: the same marker character, length checked by the caller. */
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})\s*$/;
/** Container prefix stripped before fence detection (`>`, `> >`, ...). */
const BLOCKQUOTE_PREFIX = /^(?: {0,3}> ?)+/;

/** First word of a fence info string, lowercased - the language token. */
function fenceLanguage(info: string): string {
  return info.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? "";
}

/**
 * Index the fenced code blocks of markdown text, in document order.
 *
 * Follows CommonMark's fence rules at the block level: backtick and tilde
 * fences of 3+ characters, an info string (backtick fences cannot carry a
 * backtick), a closing fence of the same character at least as long as the
 * opener, and up to 3 spaces of indentation. Blockquote prefixes are stripped
 * so a fence inside a quote still indexes; an unterminated fence at end of
 * text counts as a block with the remaining lines as its source, so a
 * streaming message's ordinal does not shift when its closing fence arrives.
 *
 * Known limit: fences nested deeper inside list items (4+ spaces of content
 * indentation) are not distinguished from indented code. The resolver reports
 * what it indexed rather than guessing.
 */
export function parseFencedBlocks(text: string): FencedBlock[] {
  const blocks: FencedBlock[] = [];
  let open: { char: string; length: number; info: string; body: string[] } | null = null;

  const close = (): void => {
    if (open === null) return;
    blocks.push({
      index: blocks.length,
      language: fenceLanguage(open.info),
      info: open.info.trim(),
      source: open.body.join("\n"),
    });
    open = null;
  };

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(BLOCKQUOTE_PREFIX, "");
    if (open !== null) {
      const closing = FENCE_CLOSE.exec(line);
      if (closing && closing[1][0] === open.char && closing[1].length >= open.length) {
        close();
      } else {
        open.body.push(line);
      }
      continue;
    }
    const match = FENCE_OPEN.exec(line);
    if (!match) continue;
    const marker = match[2];
    const info = match[3].trim();
    // A backtick info string may not contain a backtick (CommonMark).
    if (marker[0] === "`" && info.includes("`")) continue;
    open = { char: marker[0], length: marker.length, info, body: [] };
  }
  close();
  return blocks;
}

/** Split `<partIndex>:<fenceIndex>`; null when it is not that shape. */
export function parsePartId(partId: string): { partIndex: number; fenceIndex: number } | null {
  const match = /^(\d+):(\d+)$/.exec(partId);
  if (!match) return null;
  const partIndex = Number(match[1]);
  const fenceIndex = Number(match[2]);
  if (!Number.isSafeInteger(partIndex) || !Number.isSafeInteger(fenceIndex)) return null;
  return { partIndex, fenceIndex };
}

/**
 * Fence language -> artifact kind. Unknown languages render as plain code.
 *
 * `ts`/`js` are intentionally absent: only the JSX dialect is a component
 * module, so plain TypeScript/JavaScript stays `code` (the default).
 */
const KIND_BY_LANGUAGE: Readonly<Record<string, ArtifactKind>> = {
  html: "html",
  htm: "html",
  svg: "svg",
  markdown: "markdown",
  md: "markdown",
  json: "json",
  mermaid: "mermaid",
  tsx: "tsx",
  jsx: "jsx",
};

export function artifactKindOf(language: string): ArtifactKind {
  return KIND_BY_LANGUAGE[language.toLowerCase()] ?? "code";
}

/* ── normalized messages (storage rows and live runtime messages) ──────── */

/** The minimal part shape the resolver reads. */
export interface ArtifactSourcePart {
  type: string;
  text?: string;
  /** Runtime streaming status of a text part (`running` while arriving). */
  status?: string;
}

/** The minimal message shape the resolver reads. */
export interface ArtifactSourceMessage {
  id: string;
  parts: readonly ArtifactSourcePart[];
}

/** One stored message row, as `GET /api/conversations/:id/messages` returns it. */
export interface StoredMessageRow {
  id: string;
  parent_id?: string | null;
  format?: string;
  content: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The runtime-visible parts of one stored AI SDK message, in order.
 *
 * The installed `@assistant-ui/ai-sdk` converter drops `step-start` parts (and
 * user `file` parts) before a message reaches the runtime, so the runtime's
 * part index - the one the identity provider records - indexes this filtered
 * list, not the raw stored array. Unsupported part types are dropped by the
 * converter too; a message carrying one can shift the index, which is why a
 * mismatch is reported as `part_missing` rather than guessed around.
 */
export function storedMessageParts(content: unknown): ArtifactSourcePart[] {
  if (!isRecord(content) || !Array.isArray(content.parts)) return [];
  const role = typeof content.role === "string" ? content.role : "";
  const parts: ArtifactSourcePart[] = [];
  for (const raw of content.parts) {
    if (!isRecord(raw) || typeof raw.type !== "string") continue;
    if (raw.type === "step-start") continue;
    if (role === "user" && raw.type === "file") continue;
    parts.push({
      type: raw.type,
      ...(typeof raw.text === "string" ? { text: raw.text } : {}),
    });
  }
  return parts;
}

/* ── live conversation cache (mounted chat) ─────────────────────────────── */

/** What a mounted chat publishes for its conversation. */
export interface LiveConversationSource {
  /** The thread's messages, read synchronously at resolve time. */
  messages: () => readonly ArtifactSourceMessage[];
}

const liveSources = new Map<string, LiveConversationSource>();

/**
 * Publish the mounted chat's live messages for `conversationId`.
 *
 * @returns A disposer that removes only this publication (never a newer one
 *   for the same conversation).
 */
export function publishLiveConversationSource(
  conversationId: string,
  source: LiveConversationSource,
): () => void {
  liveSources.set(conversationId, source);
  return () => {
    if (liveSources.get(conversationId) === source) liveSources.delete(conversationId);
  };
}

/** The mounted chat's source for a conversation, or null when it is not mounted. */
export function readLiveConversationSource(conversationId: string): LiveConversationSource | null {
  return liveSources.get(conversationId) ?? null;
}

/** Test-only reset: the registry is module state with no persistence. */
export function resetLiveConversationSourcesForTests(): void {
  liveSources.clear();
}

/* ── HTTP adapter (existing messages API) ───────────────────────────────── */

/** A messages response that is not the documented `{ messages: [...] }` shape. */
export class InvalidMessagesPayloadError extends Error {
  constructor() {
    super("Invalid messages payload");
    this.name = "InvalidMessagesPayloadError";
  }
}

/**
 * Read a conversation's stored message rows through the app's REST layer.
 *
 * @throws `ApiError` from the API layer (404 = conversation gone) or
 *   {@link InvalidMessagesPayloadError} when the body is not the documented shape.
 */
export async function fetchStoredMessages(conversationId: string): Promise<StoredMessageRow[]> {
  const payload = await apiJson<unknown>(
    `/api/conversations/${encodeURIComponent(conversationId)}/messages`,
    undefined,
    "right-panel",
  );
  if (!isRecord(payload) || !Array.isArray(payload.messages)) {
    throw new InvalidMessagesPayloadError();
  }
  const rows: StoredMessageRow[] = [];
  let dropped = 0;
  for (const raw of payload.messages) {
    if (!isRecord(raw) || typeof raw.id !== "string") {
      dropped += 1;
      continue;
    }
    rows.push({
      id: raw.id,
      parent_id: typeof raw.parent_id === "string" ? raw.parent_id : null,
      format: typeof raw.format === "string" ? raw.format : undefined,
      content: raw.content,
    });
  }
  // One malformed row must not erase its valid siblings, but it is a server
  // contract violation worth a structured line.
  if (dropped > 0) {
    logger.warn("right-panel", "artifact_messages_rows_dropped", {
      conversationId,
      dropped,
    });
  }
  return rows;
}

/* ── the resolver ───────────────────────────────────────────────────────── */

export interface ArtifactSourceDeps {
  /** Overrides the live-cache lookup (tests). */
  liveSource?: (conversationId: string) => LiveConversationSource | null;
  /** Overrides the HTTP read (tests). */
  fetchMessages?: (conversationId: string) => Promise<readonly StoredMessageRow[]>;
}

/** Locate `ref` in one already-normalized message list. */
function resolveInMessages(
  messages: readonly ArtifactSourceMessage[],
  ref: ArtifactRef,
  location: { partIndex: number; fenceIndex: number },
): ArtifactSourceResult {
  const message = messages.find((candidate) => candidate.id === ref.messageId);
  if (!message) return { status: "unavailable", reason: "message_missing" };

  const part = message.parts[location.partIndex];
  if (!part) return { status: "unavailable", reason: "part_missing" };
  if (part.type !== "text" || typeof part.text !== "string") {
    return { status: "unavailable", reason: "non_text_part" };
  }

  const fence = parseFencedBlocks(part.text)[location.fenceIndex];
  if (!fence) return { status: "unavailable", reason: "fence_out_of_range" };

  // A running text part is still arriving: the fence body is a prefix, so
  // consumers must not treat it as the final source (copy/download are held).
  const streaming = part.status === "running";
  return {
    status: "ok",
    kind: artifactKindOf(fence.language),
    language: fence.language,
    source: fence.source,
    ...(streaming ? { streaming: true } : {}),
  };
}

/**
 * Resolve an artifact ref to its fence source.
 *
 * The mounted chat's live cache answers when it holds the message; otherwise
 * the stored conversation is read over the messages API. Never throws: a stale
 * ref resolves to `unavailable`, a failed read to `error`.
 */
export async function resolveArtifactSource(
  ref: ArtifactRef,
  deps: ArtifactSourceDeps = {},
): Promise<ArtifactSourceResult> {
  const location = parsePartId(ref.partId);
  if (location === null) return { status: "unavailable", reason: "part_missing" };

  const live = (deps.liveSource ?? readLiveConversationSource)(ref.conversationId);
  const liveMessages = live?.messages() ?? null;
  // The live cache is preferred only when it actually holds the message: a
  // mounted chat with a bounded history window may not have this one loaded,
  // and the stored conversation is still authoritative for the rest.
  if (liveMessages?.some((message) => message.id === ref.messageId)) {
    return resolveInMessages(liveMessages, ref, location);
  }

  let rows: readonly StoredMessageRow[];
  try {
    rows = await (deps.fetchMessages ?? fetchStoredMessages)(ref.conversationId);
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404) {
      return { status: "unavailable", reason: "conversation_missing" };
    }
    const reason: ArtifactErrorReason =
      cause instanceof InvalidMessagesPayloadError ? "invalid_response" : "fetch_failed";
    logger.warn("right-panel", "artifact_source_failed", {
      conversationId: ref.conversationId,
      messageId: ref.messageId,
      reason,
      errorType: cause instanceof Error ? cause.name : typeof cause,
    });
    return { status: "error", reason };
  }

  return resolveInMessages(
    rows.map((row) => ({ id: row.id, parts: storedMessageParts(row.content) })),
    ref,
    location,
  );
}
