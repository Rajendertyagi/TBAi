/**
 * A real OpenAI-compatible streaming endpoint, for OpenCode runtime tests.
 *
 * ## Why this exists
 *
 * Proving anything about OpenCode's context handling needs a model that will
 * actually answer. Every real provider is a poor substitute: it costs money,
 * needs a key, has its own quota and routing rules, and - the real problem -
 * cannot be told to hold a small context window. OpenCode decides when to
 * compact against the model's declared limit, so without a model that reports a
 * small one, automatic compaction is unreachable in a test.
 *
 * ## What this is NOT
 *
 * It is not a fake TBAi. Nothing here reimplements TBAi's production path: a
 * test still spawns the real `opencode serve`, still authenticates to it, still
 * creates a session through it, and still consumes its event stream. Only the
 * upstream model is replaced, which is the one substitution that cannot
 * invalidate a conclusion about OpenCode's behaviour.
 *
 * ## Token counts are measured, never invented
 *
 * `usage` is computed by running a real BPE encoder (`gpt-tokenizer`) over the
 * prompt this server actually received. That matters more than it looks: the
 * context-occupancy proofs compare a numerator derived from provider-reported
 * tokens against the conversation that produced them. A hardcoded or estimated
 * number would let those proofs pass no matter what OpenCode did. Because the
 * count comes from the real request, a longer conversation genuinely reports a
 * larger prompt, so OpenCode's own accumulation - and its decision to compact -
 * is exercised rather than bypassed.
 *
 * This module stays model-agnostic on purpose: it knows how to stream a reply,
 * emit a tool call, and summarise. It contains no compaction policy.
 */

import { encode } from "gpt-tokenizer";

/** One tool call OpenCode asked for, as it arrived. */
export interface StubToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: unknown;
}

/** One tool the caller offered, as it arrived. */
export interface StubTool {
  readonly type?: string;
  readonly function?: { readonly name?: string };
}

/** One recorded `/v1/chat/completions` request. */
export interface StubRequest {
  /** Monotonic per-stub counter, so ordering is assertable. */
  readonly sequence: number;
  readonly model: string;
  readonly messages: ReadonlyArray<Record<string, unknown>>;
  /** Tools offered with this request; empty when the caller offered none. */
  readonly tools: readonly StubTool[];
  /** True when the request carried at least one tool result. */
  readonly carriesToolResult: boolean;
  /** True when OpenCode offered at least one tool schema. */
  readonly offersTools: boolean;
  /** BPE token count of the whole serialised message list. */
  readonly promptTokens: number;
}

/** One provider error the stub returned instead of a reply. */
export interface StubErrorResponse {
  /** The request this error answered, so an error is attributable to a turn. */
  readonly sequence: number;
  /** The HTTP status sent. */
  readonly status: number;
  /** Epoch-ms at which the error was sent, for ordering against server events. */
  readonly at: number;
}

/**
 * How the stub fails an agent turn.
 *
 * The point is to make a provider failure deterministic rather than
 * timing-dependent: the test decides exactly how many turns fail and with which
 * status, so the retry path can be exercised without waiting for a real quota or
 * outage. `status` defaults to 429 because that is the clearest retryable
 * failure; a test can send a 5xx instead.
 */
export interface StubErrorOptions {
  /** HTTP status. Defaults to 429 (rate limited). */
  readonly status?: number;
  /** Human-readable message placed in the OpenAI-compatible error body. */
  readonly message?: string;
  /**
   * Value for the `Retry-After` header, in seconds. Omitted by default so the
   * caller sees the server's own backoff rather than one this stub invented.
   */
  readonly retryAfterSeconds?: number;
}

/** What the stub should do with a request. */
export type StubBehaviour = "text" | "tool-call" | "summary" | "retryable-error";

export interface StubProviderOptions {
  /** Model id the stub answers as. Must match the config's `modelID`. */
  readonly model?: string;
  /**
   * Chooses the reply. The default streams plain text and answers OpenCode's
   * summarisation request with a template-compliant summary; a test passes its
   * own to drive a tool call.
   *
   * A custom `respond` OWNS every request, including the summarisation one. When
   * overriding it, return {@link summariseStubRequest}'s verdict for compaction
   * requests or compaction will fail with `Compaction produced no summary` -
   * which is OpenCode correctly rejecting a reply that carried no summary.
   */
  readonly respond?: (request: StubRequest) => StubBehaviour | Promise<StubBehaviour>;
  /** Text used for the first plain-text reply. */
  readonly text?: string;
  /** Status/body/header used when `respond` returns `"retryable-error"`. */
  readonly error?: StubErrorOptions;
  /**
   * Hold the first non-summary model request open until {@link StubProvider.release}
   * is called. Used by the interrupted-turn recovery E2E tests to create a
   * genuinely unfinished turn (execution started, no assistant persisted, no
   * idle marker). Only the FIRST request is held; later requests (e.g. a
   * recovery re-submission) answer normally, so recovery can be observed.
   */
  readonly holdFirstRequest?: boolean;
  /**
   * Split the text reply into SSE deltas of about this many characters.
   *
   * 0 (default) keeps the historical single-delta reply, so existing tests see
   * exactly the bytes they saw before. A positive size makes the reply
   * observably incremental, which is what a mid-stream test needs.
   */
  readonly chunkChars?: number;
  /** Pause between text deltas, in ms. 0 emits them back-to-back. */
  readonly chunkDelayMs?: number;
  /**
   * After this many text deltas, keep the response OPEN until
   * {@link StubProvider.release} is called (or the control endpoint
   * `POST /__e2e/release`). This is the barrier a test uses to switch context
   * while the model turn is genuinely mid-stream.
   */
  readonly holdAfterChunk?: number;
}

/**
 * How the stub would classify a request on its own.
 *
 * Exported so a test overriding `respond` can defer for compaction requests
 * instead of accidentally answering them as ordinary turns.
 */
export function summariseStubRequest(request: StubRequest): StubBehaviour {
  return looksLikeSummaryRequest(request.messages) ? "summary" : "text";
}

export interface StubProvider {
  /** Base URL to put in `providers.<id>.settings.baseURL`. */
  readonly baseURL: string;
  /** The model id the stub answers as. */
  readonly model: string;
  /** Every request received, in order. */
  readonly requests: readonly StubRequest[];
  /**
   * Requests that carried a non-empty `tools` array.
   *
   * Named for what it filters, which the previous name did not: it was
   * `toolCallRequests` documented as "requests whose reply was a tool call"
   * while actually filtering on whether the CALLER offered tools. Nothing
   * consumed it, so the mismatch was invisible, and it was exactly the filter a
   * test needs to prove OpenCode offered tool schemas to the provider.
   */
  readonly requestsOfferingTools: readonly StubRequest[];
  /** Requests that carried at least one tool result. */
  readonly toolResultRequests: readonly StubRequest[];
  /** Every request answered with a provider error, in order. */
  readonly errorResponses: readonly StubErrorResponse[];
  /** Release a held first request and the mid-stream chunk barrier. Safe to call more than once. */
  release(): void;
  /** Stop the server. Safe to call more than once. */
  stop(): void;
}

const DEFAULT_MODEL = "tbai-stub-model";
const DEFAULT_TEXT = "OK";
/** Default retryable status: unambiguous rate limiting, not an ambiguous 4xx. */
const DEFAULT_ERROR_STATUS = 429;
/** Error body message; also what a test asserts the retry carried. */
const DEFAULT_ERROR_MESSAGE = "stub provider rate limit";

/**
 * The section headings OpenCode's summarisation prompt requires.
 *
 * Captured from a live request: OpenCode asks for "the exact section headings
 * from the template" and, when the reply does not carry them, rejects the
 * compaction with `Compaction produced no summary`. A stub that paraphrases the
 * headings therefore makes compaction fail for a reason that has nothing to do
 * with what is being tested. Read off the wire rather than guessed.
 */
const SUMMARY_SECTIONS = [
  "## Objective",
  "## Requirements",
  "## Decisions",
  "## Work State",
  "## Next Move",
  "## Relevant Files",
  "## Important Context",
] as const;

/** A summary that satisfies OpenCode's template, whatever the conversation was. */
function buildSummaryReply(): string {
  return SUMMARY_SECTIONS.map((heading, index) => {
    if (index === 0) return `${heading}\nStub conversation.`;
    if (heading === "## Work State")
      return `${heading}\n### Completed\n- Stub turn.\n\n### Active\n- (none)\n\n### Blocked\n- (none)`;
    if (heading === "## Next Move") return `${heading}\n1. Continue the stub run.`;
    return `${heading}\n- (none)`;
  }).join("\n\n");
}

/**
 * Recognises OpenCode's compaction summary request.
 *
 * Compaction uses the session's own model and asks for a structured summary, so
 * the stub must answer it or compaction cannot settle. Detected from the request
 * rather than from a flag, because the request is the only honest signal.
 */
function looksLikeSummaryRequest(messages: ReadonlyArray<Record<string, unknown>>): boolean {
  return messages.some((message) => {
    const content = typeof message.content === "string" ? message.content : "";
    return /summarize the conversation above into a structured summary/i.test(content);
  });
}

/**
 * Recognises OpenCode's title-generation request. It runs in parallel with the
 * main turn and must NOT be the request a `holdFirstRequest` barrier holds —
 * otherwise the main turn completes normally and no unfinished turn exists.
 */
function looksLikeTitleRequest(messages: ReadonlyArray<Record<string, unknown>>): boolean {
  return messages.some((message) => {
    const content = typeof message.content === "string" ? message.content : "";
    return /name conversations so the user can find them later/i.test(content);
  });
}

/** BPE count of the prompt as sent. Never estimated. */
function countPromptTokens(messages: ReadonlyArray<Record<string, unknown>>): number {
  // Serialising the real request body is what makes the count a property of the
  // prompt OpenCode actually sent, including tool schemas and role framing.
  return encode(JSON.stringify(messages)).length;
}

function sseFrame(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

const DONE_FRAME = "data: [DONE]\n\n";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Split a reply into deltas of about `size` characters, snapping to whitespace.
 *
 * `size <= 0` returns the whole text as one piece: the historical single-delta
 * behaviour every existing test depends on. Exported so the splitting contract
 * is testable without a server.
 */
export function splitReply(text: string, size: number): string[] {
  if (size <= 0) return [text];
  if (text.length <= size) return [text];
  const pieces: string[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    let end = Math.min(cursor + size, text.length);
    if (end < text.length) {
      const space = text.indexOf(" ", end);
      if (space !== -1 && space - cursor < size * 2) end = space + 1;
    }
    pieces.push(text.slice(cursor, end));
    cursor = end;
  }
  return pieces;
}

/** One streamed assistant chunk. */
function textChunk(model: string, content: string): string {
  return sseFrame({
    id: "chatcmpl-tbai-stub",
    object: "chat.completion.chunk",
    created: 0,
    model,
    choices: [{ index: 0, delta: { content }, finish_reason: null }],
  });
}

/** One streamed tool-call delta, in the shape OpenAI's API uses. */
function toolCallChunk(model: string, id: string, name: string, args: string): string {
  return sseFrame({
    id: "chatcmpl-tbai-stub",
    object: "chat.completion.chunk",
    created: 0,
    model,
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              id,
              type: "function",
              function: { name, arguments: args },
            },
          ],
        },
        finish_reason: null,
      },
    ],
  });
}

function finishChunk(model: string, finishReason: string): string {
  return sseFrame({
    id: "chatcmpl-tbai-stub",
    object: "chat.completion.chunk",
    created: 0,
    model,
    choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
  });
}

/** The `usage` block, carrying the measured prompt count and this reply's output. */
function usageBlock(promptTokens: number, completionTokens: number): Record<string, number> {
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
  };
}

/**
 * The OpenAI-compatible error response for a controlled provider failure.
 *
 * Shaped like the real API on purpose: the client under test parses this body,
 * so a non-conforming shape would prove something about the stub rather than
 * about OpenCode's retry classification.
 */
function errorResponse(options: StubErrorOptions | undefined): Response {
  const status = options?.status ?? DEFAULT_ERROR_STATUS;
  const message = options?.message ?? DEFAULT_ERROR_MESSAGE;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (options?.retryAfterSeconds !== undefined) {
    headers["Retry-After"] = String(options.retryAfterSeconds);
  }
  return new Response(
    JSON.stringify({
      error: {
        message,
        type: status === DEFAULT_ERROR_STATUS ? "rate_limit_error" : "server_error",
        code: status === DEFAULT_ERROR_STATUS ? "rate_limit_exceeded" : "server_error",
      },
    }),
    { status, headers },
  );
}

/**
 * Starts the stub on an ephemeral loopback port.
 *
 * @param options Model id and reply strategy; see {@link StubProviderOptions}.
 * @returns A handle exposing the base URL and every recorded request.
 * @throws Error when the server cannot bind.
 */
export async function startStubProvider(options: StubProviderOptions = {}): Promise<StubProvider> {
  const model = options.model ?? DEFAULT_MODEL;
  const requests: StubRequest[] = [];
  const errorResponses: StubErrorResponse[] = [];
  let sequence = 0;

  // Barrier for interrupted-turn tests: the first non-summary request waits here
  // until released. A deferred promise is used (not a sleep) so the wait is
  // deterministic and the event loop stays free — the same property the B1
  // runner fix depends on.
  let holdResolve: (() => void) | null = null;
  let firstHeld = false;
  const hold = options.holdFirstRequest
    ? new Promise<void>((resolve) => {
        holdResolve = resolve;
      })
    : null;
  /**
   * Mid-stream barrier: after `holdAfterChunk` text deltas the response stays
   * open until released. Separate from the first-request hold on purpose - a
   * later request (title generation) must not release a stream the test is
   * still preparing to switch away from.
   */
  let chunkResolve: (() => void) | null = null;
  const chunkBarrier = new Promise<void>((resolve) => {
    chunkResolve = resolve;
  });
  const releaseChunks = (): void => {
    chunkResolve?.();
    chunkResolve = null;
  };
  const release = (): void => {
    holdResolve?.();
    holdResolve = null;
    releaseChunks();
  };

  /** Monotonic request counter. Named so the call site reads as a call, not an assignment. */
  const nextSequence = (): number => {
    sequence += 1;
    return sequence;
  };

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    // A chunked reply with a mid-stream barrier keeps the response open on
    // purpose; the default 10 s idle timeout would cut the stream.
    idleTimeout: 120,
    async fetch(request) {
      const url = new URL(request.url);
      // Control plane for mid-stream tests: release the chunk barrier (and any
      // held first request) from the spec without reaching into this process.
      if (url.pathname === "/__e2e/release") {
        release();
        return new Response("released");
      }
      // OpenCode's compatible runtime also probes the model list before use.
      if (url.pathname === "/v1/models") {
        return Response.json({ object: "list", data: [{ id: model, object: "model" }] });
      }
      if (!url.pathname.endsWith("/chat/completions")) {
        return new Response("not found", { status: 404 });
      }

      const body = (await request.json().catch(() => ({}))) as {
        model?: string;
        messages?: Array<Record<string, unknown>>;
        tools?: unknown[];
      };
      const messages = body.messages ?? [];
      const tools = Array.isArray(body.tools) ? (body.tools as StubTool[]) : [];
      const promptTokens = countPromptTokens(messages);
      const carriesToolResult = messages.some((message) => message.role === "tool");
      const record: StubRequest = {
        sequence: nextSequence(),
        model: body.model ?? model,
        messages,
        tools,
        carriesToolResult,
        offersTools: tools.length > 0,
        promptTokens,
      };
      requests.push(record);

      const behaviour =
        (await options.respond?.(record)) ??
        (looksLikeSummaryRequest(messages) ? "summary" : "text");

      // Hold the first MAIN-TURN request to create an unfinished turn. Title
      // generation and compaction run in parallel with the turn and must not be
      // held — otherwise the main turn completes and no unfinished turn exists.
      // The request is already recorded (so evidence proves the model was
      // reached), but no response bytes are sent until the test releases it.
      if (hold && behaviour !== "summary" && !looksLikeTitleRequest(messages) && !firstHeld) {
        firstHeld = true;
        await hold;
      }

      if (behaviour === "retryable-error") {
        errorResponses.push({
          sequence: record.sequence,
          status: options.error?.status ?? DEFAULT_ERROR_STATUS,
          at: Date.now(),
        });
        return errorResponse(options.error);
      }

      const reply = behaviour === "summary" ? buildSummaryReply() : (options.text ?? DEFAULT_TEXT);
      const completionTokens = encode(reply).length;

      /** One planned SSE step; `holdHere` waits for the mid-stream barrier. */
      const plan: Array<{ frame: string; holdHere?: boolean }> = [];
      if (behaviour === "tool-call") {
        const call: StubToolCall = {
          id: `call_${record.sequence}`,
          name: "read",
          arguments: { filePath: "README.md" },
        };
        plan.push({
          frame: toolCallChunk(model, call.id, call.name, JSON.stringify(call.arguments)),
        });
        plan.push({ frame: finishChunk(model, "tool_calls") });
      } else {
        const pieces = splitReply(reply, options.chunkChars ?? 0);
        pieces.forEach((piece, index) => {
          plan.push({
            frame: textChunk(model, piece),
            holdHere: options.holdAfterChunk !== undefined && index + 1 === options.holdAfterChunk,
          });
        });
        plan.push({ frame: finishChunk(model, "stop") });
      }
      plan.push({
        frame: sseFrame({
          id: "chatcmpl-tbai-stub",
          object: "chat.completion.chunk",
          created: 0,
          model,
          choices: [],
          usage: usageBlock(promptTokens, completionTokens),
        }),
      });
      plan.push({ frame: DONE_FRAME });

      const headers = {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      };
      const incremental =
        (options.chunkChars ?? 0) > 0 ||
        (options.chunkDelayMs ?? 0) > 0 ||
        options.holdAfterChunk !== undefined;
      if (!incremental) {
        // The historical path: one complete SSE body, byte-identical.
        return new Response(plan.map((step) => step.frame).join(""), { headers });
      }

      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          try {
            for (const step of plan) {
              controller.enqueue(encoder.encode(step.frame));
              if (step.holdHere) await chunkBarrier;
              if ((options.chunkDelayMs ?? 0) > 0) await sleep(options.chunkDelayMs!);
            }
            controller.close();
          } catch {
            try {
              controller.close();
            } catch {
              /* already closed */
            }
          }
        },
      });
      return new Response(stream, { headers });
    },
  });

  let stopped = false;
  return {
    baseURL: `http://127.0.0.1:${server.port}/v1`,
    model,
    requests,
    get requestsOfferingTools() {
      return requests.filter((request) => request.offersTools);
    },
    get toolResultRequests() {
      return requests.filter((request) => request.carriesToolResult);
    },
    errorResponses,
    release,
    stop() {
      if (stopped) return;
      stopped = true;
      // Release any held request so the handler cannot leak on shutdown.
      release();
      server.stop(true);
    },
  };
}
