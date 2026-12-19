/**
 * OpenCode browser bridge: the backend contract behind the provisioned
 * OpenCode plugin.
 *
 * Direct Chat reaches the browser through AI SDK tools (`src/tools/index.ts`).
 * OpenCode does not consume that assembly: TBAi runs ONE managed OpenCode
 * server process with many sessions inside it, so a per-conversation browser
 * session cannot be selected by environment. The plugin instead calls TBAi over
 * loopback and names itself with the pair TBAi already stores on the
 * conversation row: `(opencode_service_owner, opencode_session_id)`.
 *
 * This module owns the three non-HTTP steps of that contract:
 *
 * 1. **Credential** - reads the bridge pointer
 *    (`<DATA_DIR>/opencode-browser-bridge.json`, written by
 *    `services/opencode/browserPluginProvisioning.ts`) and compares the
 *    presented bearer token in constant time. The token is never logged.
 * 2. **Resolution** - the pair becomes a conversation id through
 *    `conversationService.findByOpenCodeSession` (the UNIQUE owner/session
 *    index, with the same owner canonicalization the storage layer always
 *    applies), then a `WorkspaceRef` through the same read-only scope resolver
 *    every browser command uses. An unmapped pair is a typed refusal - there is
 *    deliberately no fallback to a global or "current" session.
 * 3. **Dispatch** - `browser` and `browser_action` executed through the exact
 *    services the Direct tool layer uses (`browserTabService`,
 *    `browserSessionManager`, the same typed command builders), preserving
 *    content-boundary markers, the byte cap, screenshot registration/opaque
 *    ids and the stale-action drop.
 *
 * The plugin input is untrusted data (page text, URLs): it is validated by the
 * route's Zod schema and never logged here.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { z } from "zod";
import {
  BRIDGE_POINTER_FILE,
  type BrowserBridgePointer,
} from "../opencode/browserPluginProvisioning";
import { conversationService } from "../storage";
import type { WorkspaceRef } from "../../shared/workspaceRef";
import {
  buildBrowserActionCommand,
  buildBrowserReadCommand,
  type BrowserExecuteOptions,
} from "../browser";
import type { BrowserActionArgs, BrowserReadArgs } from "../../lib/validation";
import { ToolError } from "../tools";
import { redactBrowserOutput } from "./redaction";
import { browserSessionManager, type BrowserSessionManager } from "./sessionManager";
import { browserTabService, type BrowserTabService } from "./tabs";

/**
 * Pointer shape version this reader understands. Mirrors the writer's private
 * constant (`browserPluginProvisioning.ts`); a reader refuses what it does not
 * know rather than guessing at a newer shape.
 */
export const BRIDGE_POINTER_SUPPORTED_VERSION = 1;

/** Why the pointer could not be used; stable codes for logs and the route. */
export type BridgePointerFailureReason = "missing" | "unreadable" | "unsupported";

/**
 * Typed pointer outcome: `pointer` is set on success, `reason` on failure.
 *
 * Deliberately flat fields instead of a discriminated union: this module is
 * also compiled by the backend test project, which runs with
 * `strictNullChecks: false` and therefore does not narrow unions. A nullable
 * property is readable under both configurations; callers check `pointer`.
 */
export interface BridgePointerReadResult {
  /** The validated pointer, or null when it could not be used. */
  readonly pointer: BrowserBridgePointer | null;
  /** Stable failure reason, or null on success. */
  readonly reason: BridgePointerFailureReason | null;
}

/** The pointer shape, validated like any other file input. */
const bridgePointerSchema = z.object({
  version: z.number().int(),
  baseUrl: z.string().min(1),
  token: z.string().min(1),
});

/**
 * Read and validate the bridge pointer.
 *
 * The file is re-read on every call: the listener rewrites `baseUrl` when the
 * port moves while the token stays for the launch, so a cached copy would
 * eventually answer with a stale origin or a token from an earlier launch.
 *
 * @param file - Pointer path; defaults to the listener-published one.
 * @returns The pointer, or a typed reason (`missing` file, `unreadable`
 *   content, `unsupported` version).
 */
export function readBridgePointer(file: string = BRIDGE_POINTER_FILE): BridgePointerReadResult {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return { pointer: null, reason: code === "ENOENT" ? "missing" : "unreadable" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { pointer: null, reason: "unreadable" };
  }
  const shape = bridgePointerSchema.safeParse(parsed);
  if (!shape.success) return { pointer: null, reason: "unreadable" };
  if (shape.data.version !== BRIDGE_POINTER_SUPPORTED_VERSION) {
    return { pointer: null, reason: "unsupported" };
  }
  return { pointer: shape.data, reason: null };
}

/**
 * Extract the bearer credential from an `Authorization` header.
 *
 * @param header - The raw header value, if any.
 * @returns The credential, or null when the header is absent or malformed.
 */
export function parseBearerToken(header: string | null | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer[ \t]+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

/**
 * Constant-time bearer-token comparison.
 *
 * `crypto.timingSafeEqual` requires equal-length buffers and throws otherwise,
 * so the lengths are compared first and a mismatch answers `false` without an
 * exception. A token's length is not a secret (the pointer token is fixed
 * width); its bytes are, and those are compared in constant time.
 *
 * @param presented - The credential the caller sent (null when absent).
 * @param expected - The pointer's token.
 * @returns True only for an exact match.
 */
export function verifyBridgeToken(presented: string | null | undefined, expected: string): boolean {
  if (!presented || !expected) return false;
  const a = Buffer.from(presented, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Stable refusal: the (owner, session) pair names no conversation.
 *
 * The pair is the identity, never the session id alone - a subagent/child
 * session, a stale id, or a session id paired with another service owner all
 * land here, and none of them may be guessed onto the active conversation.
 */
export class BridgeSessionUnmappedError extends Error {
  constructor() {
    super("The OpenCode session is not mapped to a TBAi conversation");
    this.name = "BridgeSessionUnmappedError";
  }
}

/** A resolved bridge target: the conversation and its canonical browser scope. */
export interface BridgeTarget {
  conversationId: string;
  ref: WorkspaceRef;
}

/**
 * Resolve one OpenCode identity pair to its conversation and browser scope.
 *
 * @param serviceOwner - Canonical service owner from the trusted plugin context.
 * @param sessionID - The OpenCode session the plugin is running in.
 * @param sessions - Session manager whose scope resolver is used; defaults to
 *   the process-wide one.
 * @returns The conversation id and its `WorkspaceRef`.
 * @throws {BridgeSessionUnmappedError} when no conversation carries the pair.
 */
export async function resolveBridgeTarget(
  serviceOwner: string,
  sessionID: string,
  sessions: BrowserSessionManager = browserSessionManager,
): Promise<BridgeTarget> {
  const conversation = await conversationService.findByOpenCodeSession(serviceOwner, sessionID);
  if (!conversation) throw new BridgeSessionUnmappedError();
  const ref = await sessions.resolveConversationScope(conversation.id);
  return { conversationId: conversation.id, ref };
}

/** One validated bridge tool call. */
export type BridgeToolCall =
  | { tool: "browser"; input: BrowserReadArgs }
  | { tool: "browser_action"; input: BrowserActionArgs };

/** The services a bridge call dispatches to; production uses the shared ones. */
export interface BridgeRuntime {
  sessions?: BrowserSessionManager;
  tabs?: BrowserTabService;
}

/**
 * Execute one bridge tool call in a resolved conversation scope.
 *
 * The dispatch mirrors the Direct tool layer's `browser`/`browser_action`
 * executes in `src/tools/index.ts` exactly - same command builders, same
 * services, same return shapes - so a tool behaves identically whichever
 * runtime reaches it. It is expressed here rather than imported from the tool
 * assembly because an AI SDK `tool()` object is not a callable contract for a
 * non-AI caller; a later change can converge both on this function.
 *
 * @param target - The resolved conversation and scope.
 * @param call - The validated tool name and input.
 * @param options - Cancellation, threaded down to the CLI.
 * @param runtime - Injectable services for tests.
 * @returns The tool-visible result (the same value the Direct tool returns).
 */
export async function executeBridgeTool(
  target: BridgeTarget,
  call: BridgeToolCall,
  options: BrowserExecuteOptions = {},
  runtime: BridgeRuntime = {},
): Promise<unknown> {
  const sessions = runtime.sessions ?? browserSessionManager;
  const tabs = runtime.tabs ?? browserTabService;

  if (call.tool === "browser") {
    const a = call.input;
    if (a.action === "open") {
      if (!a.url) throw new ToolError("open requires a url");
      // An agent open goes through the owned path: the tab is marked
      // agent-owned and becomes the target a later action is checked against.
      await tabs.newTab(target.ref, { url: a.url, owner: "agent" });
      // The tab opens the real URL; the echoed result is model-visible, so it
      // goes through the same redaction as every other browser output.
      return {
        action: "open",
        ok: true,
        exitCode: 0,
        stdout: redactBrowserOutput(a.url),
        stderr: "",
      };
    }
    // Reads keep the managed path: content-boundary markers, byte cap,
    // redaction and screenshot registration all live below this call.
    return sessions.runCommandForConversation(target.conversationId, buildBrowserReadCommand(a), {
      abortSignal: options.abortSignal,
    });
  }

  const a = call.input;
  // Run only against the tab the agent resolved earlier: if the user switched
  // tabs in between, the action is dropped instead of being retargeted at
  // whatever is active now.
  const targetId = await tabs.resolveAgentTarget(target.ref);
  const outcome = await tabs.runAgentAction(target.ref, targetId, buildBrowserActionCommand(a), {
    abortSignal: options.abortSignal,
  });
  if (outcome.status === "dropped") {
    return {
      action: a.action,
      ok: false,
      exitCode: null,
      stdout: "",
      stderr: "browser action dropped: the tab it was meant for is no longer active",
    };
  }
  return outcome.result;
}
