/**
 * The form-to-chat bridge for generated UI (Phase 4B).
 *
 * Owner: `web/src/features/genui/`. ONE app-owned action, `submitResponse`:
 * it serializes the collected decisions into one readable user message and
 * appends it through the CURRENT host's established thread API. It never
 * executes a tool, MCP call, filesystem command or scheduler action - the
 * ordinary assistant run handles whatever the user's message asks for.
 */
import type { AssistantClient } from "@assistant-ui/react";
import {
  evaluateVisibility,
  getByPath,
  runValidationCheck,
  type Spec,
  type StateModel,
  type ValidationCheck,
  type VisibilityCondition,
} from "@json-render/core";

/** What the fence shows about the last submit. */
export type GenUISubmitStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "sent" }
  | { readonly kind: "blocked"; readonly reason: string }
  | { readonly kind: "error"; readonly message: string };

export interface SubmitResponseParams {
  readonly title?: string;
  readonly fields: Record<string, unknown>;
}

function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.filter((item) => !isEmptyValue(item)).length === 0;
  return false;
}

/** One field value as readable text (booleans and lists included). */
function formatValue(value: unknown): string {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) {
    return value
      .filter((item) => !isEmptyValue(item))
      .map((item) => formatValue(item))
      .join(", ");
  }
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return value.trim();
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Field errors for the form the spec declares.
 *
 * The surface's ValidationProvider does not expose its result to actions, and
 * json-render's own docs warn that `validateForm` does not prevent the next
 * action from running - so the SAME catalog checks are run synchronously over
 * the same store snapshot the form renders.
 *
 * @param spec The rendered spec.
 * @param stateModel The block store's current state.
 * @returns One message per failing check.
 */
export function validationErrors(spec: Spec, stateModel: StateModel): string[] {
  const errors: string[] = [];
  // JSON Pointer resolution is the core library's: same ~1/~0 decoding,
  // missing-path undefined, array indices - verified against the installed
  // getByPath before replacing the hand-rolled reader.
  const readPointer = (pointer: string): unknown => getByPath(stateModel, pointer);
  const check = (key: string, element: Spec["elements"][string]): void => {
    const checks = element.props.checks;
    if (!Array.isArray(checks) || checks.length === 0) return;
    const expression = element.props.value ?? element.props.checked;
    if (expression === null || typeof expression !== "object" || Array.isArray(expression)) {
      return;
    }
    const raw = expression as Record<string, unknown>;
    // Same binding kinds the renderer resolves: absolute state pointers.
    // `$item` / `$bindItem` are RELATIVE to a repeat item scope this action
    // does not have, and resolving them against the global model would read
    // undefined and falsely block a filled row - so they are skipped (no
    // block) rather than mis-resolved. The renderer's own field validation
    // still shows their errors inline.
    const path =
      typeof raw.$bindState === "string"
        ? raw.$bindState
        : typeof raw.$state === "string"
          ? raw.$state
          : null;
    if (path === null) return;
    const value = readPointer(path);
    for (const candidate of checks) {
      if (candidate === null || typeof candidate !== "object") continue;
      const check = candidate as Record<string, unknown>;
      if (typeof check.type !== "string") continue;
      // `enabled` is a VisibilityCondition (the SAME type as `visible`), so a
      // state expression like { $state: "/strict", eq: true } is resolved by
      // the visibility evaluator - never by truthiness or resolveDynamicValue.
      const enabled = check.enabled as VisibilityCondition | undefined;
      if (enabled !== undefined && !evaluateVisibility(enabled, { stateModel })) continue;
      const validationCheck: ValidationCheck = {
        type: check.type,
        message: typeof check.message === "string" ? check.message : check.type,
        ...(check.args !== null && typeof check.args === "object" && !Array.isArray(check.args)
          ? { args: check.args as Record<string, unknown> }
          : {}),
      };
      const result = runValidationCheck(validationCheck, { value, stateModel });
      if (!result.valid) errors.push(result.message || `${key}: ${validationCheck.message}`);
    }
  };

  const visited = new Set<string>();
  const walk = (key: string): void => {
    if (visited.has(key)) return;
    visited.add(key);
    const element = spec.elements[key];
    if (element === undefined) return;
    // Hidden conditional sections must not block submission: resolve
    // `visible` with the SAME semantics the renderer uses. Inside a
    // `repeat`, ancestor visibility is evaluated without repeat scope -
    // an under-block, never a false block.
    if (!evaluateVisibility(element.visible, { stateModel })) return;
    check(key, element);
    for (const child of element.children ?? []) walk(child);
    for (const slot of Object.values(element.slots ?? {})) for (const child of slot) walk(child);
  };
  if (spec.root !== undefined) walk(spec.root);
  return errors;
}

/**
 * The user message for a submit, or null when nothing meaningful was filled in.
 *
 * Labels are the keys as the spec author wrote them; empty fields are trimmed,
 * and multi-select / checkbox values are joined rather than dumped raw. Nested
 * objects are serialized as JSON by design - lossless and predictable beats an
 * invented prose rendering for structured values.
 * Takes the untyped action params: every field is narrowed here.
 */
export function serializeResponse(
  params: { title?: unknown; fields?: unknown } | undefined,
): string | null {
  if (!params) return null;
  const fields = params.fields;
  if (fields === null || typeof fields !== "object" || Array.isArray(fields)) return null;
  const lines: string[] = [];
  for (const [label, value] of Object.entries(fields as Record<string, unknown>)) {
    if (isEmptyValue(value)) continue;
    const text = formatValue(value);
    if (text === "") continue;
    lines.push(`- ${label.trim()}: ${text}`);
  }
  if (lines.length === 0) return null;
  const heading = typeof params.title === "string" ? params.title.trim() : "";
  return [...(heading ? [heading] : []), ...lines].join("\n");
}

export interface SubmitResponseOptions {
  /** The CURRENT host's AUI handle (never a module-global one). */
  readonly aui: Pick<AssistantClient, "thread" | "composer">;
  /** A run is in flight in this thread. */
  readonly isRunning: boolean;
  /** The thread's own send gate (offline, historical window, ...). */
  readonly isSendDisabled: boolean;
  /** Network availability, read live. */
  readonly isOffline: boolean;
  /** Receives the outcome for the inline status. */
  readonly onStatus: (status: GenUISubmitStatus) => void;
  /**
   * Field errors that block the send, checked AFTER the runtime gates so an
   * offline/running reason always wins. Omitted = no validation.
   */
  readonly validate?: () => string[];
}

/**
 * Creates the `submitResponse` handler bound to one host.
 *
 * Returns a handler that refuses while the thread cannot accept a send,
 * refuses empty responses, and reports the outcome for the inline status.
 * The entered values are never cleared here - the provider's store owns them.
 *
 * Idempotency lives at the BLOCK (the fence's LRU entry), not here: this
 * factory returns a fresh closure per call, so an inner flag would prove
 * nothing. Reset State drops the entry deliberately, allowing a fresh submit.
 *
 * What it cannot observe: `thread().append()` returns void, so an adapter
 * rejection (the transport failing later) surfaces through the runtime's own
 * error path, not as an inline error here. Only synchronous failures are
 * caught below.
 */
export function createSubmitResponseHandler(options: SubmitResponseOptions) {
  const { aui, isRunning, isSendDisabled, isOffline, onStatus } = options;

  return async (params: Record<string, unknown> | undefined): Promise<void> => {
    if (isRunning) {
      onStatus({ kind: "blocked", reason: "Wait for the current response to finish." });
      return;
    }
    if (isOffline) {
      onStatus({ kind: "blocked", reason: "You are offline. Reconnect to send." });
      return;
    }
    if (isSendDisabled) {
      onStatus({ kind: "blocked", reason: "This thread cannot accept a message right now." });
      return;
    }
    // Validation LAST: a blocked thread reports why it is blocked, not a form
    // complaint the user cannot act on yet.
    const fieldErrors = options.validate?.() ?? [];
    if (fieldErrors.length > 0) {
      onStatus({ kind: "error", message: `Fix the form first: ${fieldErrors.join("; ")}` });
      return;
    }
    const text = serializeResponse(params);
    if (text === null) {
      onStatus({ kind: "error", message: "Fill in at least one field before sending." });
      return;
    }
    try {
      aui.thread().append({
        role: "user",
        content: [{ type: "text", text }],
        runConfig: aui.composer.getState().runConfig,
        startRun: true,
      });
      onStatus({ kind: "sent" });
    } catch (error) {
      onStatus({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not send the response.",
      });
    }
  };
}
