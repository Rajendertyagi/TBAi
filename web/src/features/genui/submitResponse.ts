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
  builtInValidationFunctions,
  evaluateVisibility,
  getByPath,
  runValidationCheck,
  splitRepeatVisibility,
  type Spec,
  type StateModel,
  type ValidationCheck,
  type VisibilityCondition,
} from "@json-render/core";

/** What the fence shows about the last submit. */
export type GenUISubmitStatus =
  | { readonly kind: "idle" }
  // `summary`: what was added to the conversation, for the block's receipt.
  | { readonly kind: "sent"; readonly summary?: string }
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
  /** One repeat row's scope: the item object and where it lives in state. */
  type RowScope = { readonly item: unknown; readonly basePath: string };

  const visibilityContext = (scope: RowScope | null) =>
    scope === null
      ? { stateModel }
      : {
          stateModel,
          repeatItem: scope.item,
          repeatIndex: Number(scope.basePath.slice(scope.basePath.lastIndexOf("/") + 1)) || 0,
          // The renderer supplies it too: $bindItem operands resolve from it.
          repeatBasePath: scope.basePath,
        };

  /** The array a repeat iterates, for this row's scope. */
  const arrayOf = (path: unknown, scope: RowScope | null): unknown[] | null => {
    if (typeof path === "string") {
      const value = readPointer(path);
      return Array.isArray(value) ? value : null;
    }
    if (path === null || typeof path !== "object") return null;
    const field = (path as { $item?: unknown }).$item;
    if (typeof field !== "string" || scope === null) return null;
    const item = scope.item;
    if (item === null || typeof item !== "object") return null;
    const value = getByPath(item as Record<string, unknown>, field);
    return Array.isArray(value) ? value : null;
  };

  /** The state path of one row of a repeat. */
  const rowBase = (path: unknown, scope: RowScope | null, index: number): string => {
    if (typeof path === "string") return `${path}/${index}`;
    const field = (path as { $item: string }).$item;
    return `${scope?.basePath ?? ""}/${field}/${index}`;
  };

  const check = (key: string, element: Spec["elements"][string], scope: RowScope | null): void => {
    const checks = element.props.checks;
    if (!Array.isArray(checks) || checks.length === 0) return;
    const expression = element.props.value ?? element.props.checked;
    if (expression === null || typeof expression !== "object" || Array.isArray(expression)) {
      return;
    }
    const raw = expression as Record<string, unknown>;
    // The same binding kinds the renderer resolves: absolute state pointers,
    // plus item-relative `$bindItem` / `$item` resolved against THIS row's
    // item (the scope VisibilityContext gives the renderer).
    let value: unknown;
    if (typeof raw.$bindState === "string") value = readPointer(raw.$bindState);
    else if (typeof raw.$state === "string") value = readPointer(raw.$state);
    else if (scope !== null && typeof raw.$bindItem === "string") {
      value =
        scope.item !== null && typeof scope.item === "object"
          ? getByPath(scope.item as Record<string, unknown>, raw.$bindItem)
          : undefined;
    } else if (scope !== null && typeof raw.$item === "string") {
      value =
        scope.item !== null && typeof scope.item === "object"
          ? getByPath(scope.item as Record<string, unknown>, raw.$item)
          : undefined;
    } else return;

    for (const candidate of checks) {
      if (candidate === null || typeof candidate !== "object") continue;
      const checkDef = candidate as Record<string, unknown>;
      if (typeof checkDef.type !== "string") continue;
      // Upstream returns valid:true for a check name it does not know - a typo
      // ("requred") would silently bypass validation. This fence registers no
      // custom validators, so anything outside the built-ins is a spec error.
      if (!Object.hasOwn(builtInValidationFunctions, checkDef.type)) {
        errors.push(`${key}: unknown validation check "${checkDef.type}"`);
        continue;
      }
      // `enabled` is a VisibilityCondition (the SAME type as `visible`), so a
      // state expression like { $state: "/strict", eq: true } is resolved by
      // the visibility evaluator - never by truthiness or resolveDynamicValue.
      const enabled = checkDef.enabled as VisibilityCondition | undefined;
      if (enabled !== undefined && !evaluateVisibility(enabled, visibilityContext(scope))) {
        continue;
      }
      const validationCheck: ValidationCheck = {
        type: checkDef.type,
        message: typeof checkDef.message === "string" ? checkDef.message : checkDef.type,
        ...(checkDef.args !== null &&
        typeof checkDef.args === "object" &&
        !Array.isArray(checkDef.args)
          ? { args: checkDef.args as Record<string, unknown> }
          : {}),
      };
      const result = runValidationCheck(validationCheck, { value, stateModel });
      if (!result.valid) errors.push(result.message || `${key}: ${validationCheck.message}`);
    }
  };

  // One visit per (element, row): a repeated element is validated for each
  // item, never twice for the same one, and a cycle terminates.
  //
  // The walk mirrors `ReactiveElementRenderer` + `RepeatChildren`:
  //  - a repeat container renders ONCE and its own controls are checked at
  //    the PARENT scope;
  //  - only `children` render per row (in the row scope);
  //  - named `slots` render once, OUTSIDE the repeated children scope;
  //  - the visibility condition is split only at the OUTERMOST repeat; a
  //    nested repeat evaluates it in the existing row scope.
  const visited = new Set<string>();
  const walk = (key: string, scope: RowScope | null, inRepeat: boolean): void => {
    const visitKey = `${key}#${scope?.basePath ?? ""}`;
    if (visited.has(visitKey)) return;
    visited.add(visitKey);
    const element = spec.elements[key];
    if (element === undefined) return;
    const children = element.children ?? [];
    const slots = Object.values(element.slots ?? {}).flat();

    if (element.repeat) {
      // Nested repeats inherit the enclosing row scope; only the outermost
      // splits container vs item filter (the renderer's `repeatScope == null`).
      const { container, itemFilter } = inRepeat
        ? { container: element.visible, itemFilter: undefined }
        : splitRepeatVisibility(element.visible);
      if (!evaluateVisibility(container, visibilityContext(scope))) return;
      // The container itself renders once, at the parent scope.
      check(key, element, scope);
      // Slots are outside the repeated children scope.
      for (const slot of slots) walk(slot, scope, inRepeat);
      const items = arrayOf(element.repeat.statePath, scope);
      if (items === null) {
        for (const child of children) walk(child, scope, inRepeat);
        return;
      }
      items.forEach((item, index) => {
        const row = { item, basePath: rowBase(element.repeat?.statePath, scope, index) };
        // The renderer hides a row whose item filter is false: never
        // validate a field the user cannot see.
        if (itemFilter !== undefined && !evaluateVisibility(itemFilter, visibilityContext(row))) {
          return;
        }
        for (const child of children) walk(child, row, true);
      });
      return;
    }

    // Not a repeat: the WHOLE condition applies with this element's scope.
    if (!evaluateVisibility(element.visible, visibilityContext(scope))) return;
    check(key, element, scope);
    for (const child of [...children, ...slots]) walk(child, scope, inRepeat);
  };
  if (spec.root !== undefined) walk(spec.root, null, false);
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
      onStatus({ kind: "sent", summary: text });
    } catch (error) {
      onStatus({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not send the response.",
      });
    }
  };
}
