/**
 * Keeps every app-owned side-effect action on an explicit user press.
 *
 * `submitResponse` appends a user message, `openUrl` opens a page,
 * `downloadFile` writes a file, `copyToClipboard`/`showToast` touch the
 * environment - so a spec that binds any of them to a watcher or to an input's
 * change event could act without the user pressing anything. The handler
 * cannot see how it was dispatched, so the spec is confined BEFORE rendering:
 * these actions survive only on a Button's `press` binding, and every other
 * placement (including chained `onSuccess`/`onError` steps) is removed and
 * reported.
 */
import type { ActionBinding, Spec, UIElement } from "@json-render/core";

export const SUBMIT_ACTION = "submitResponse";

/** Every action with a side effect: press-only, never automatic. */
export const SIDE_EFFECT_ACTIONS: ReadonlySet<string> = new Set([
  SUBMIT_ACTION,
  "copyToClipboard",
  "openUrl",
  "showToast",
  "downloadFile",
]);

export interface ConfinedSubmit {
  /** The spec to render (unchanged when nothing had to be removed). */
  readonly spec: Spec;
  /** One readable reason per removed binding. */
  readonly warnings: readonly string[];
}

type Binding = ActionBinding | ActionBinding[];

type Steps = ActionBinding["onSuccess"];

/** Steps run after an action can call another action - including this one. */
function stepsCarrySubmit(steps: Steps): boolean {
  const list = steps === undefined ? [] : Array.isArray(steps) ? steps : [steps];
  return list.some(
    (step) =>
      step !== null &&
      typeof step === "object" &&
      SIDE_EFFECT_ACTIONS.has(String((step as { action?: unknown }).action)),
  );
}

/**
 * The steps without their submitResponse entries (same shape when none).
 * Generic because onSuccess and onError are distinct step types; the returned
 * value keeps the input's shape, so the assertion to `T` is sound.
 */
function stepsWithoutSubmit<T extends Steps>(steps: T): T {
  if (steps === undefined) return steps;
  const list = Array.isArray(steps) ? steps : [steps];
  const kept = list.filter(
    (step) =>
      !(
        step !== null &&
        typeof step === "object" &&
        SIDE_EFFECT_ACTIONS.has(String((step as { action?: unknown }).action))
      ),
  );
  if (kept.length === 0) return undefined as T;
  return (Array.isArray(steps) ? kept : kept[0]) as T;
}

/** The side-effect action names a binding (or its chained steps) calls. */
function sideEffectActionNames(binding: unknown): string[] {
  if (Array.isArray(binding)) return binding.flatMap(sideEffectActionNames);
  if (binding === null || typeof binding !== "object") return [];
  const entry = binding as ActionBinding;
  const names: string[] = [];
  if (SIDE_EFFECT_ACTIONS.has(entry.action)) names.push(entry.action);
  for (const steps of [entry.onSuccess, entry.onError]) {
    const list = steps === undefined ? [] : Array.isArray(steps) ? steps : [steps];
    for (const step of list) {
      if (step !== null && typeof step === "object") {
        const action = String((step as { action?: unknown }).action);
        if (SIDE_EFFECT_ACTIONS.has(action)) names.push(action);
      }
    }
  }
  return names;
}

/** Whether a binding (or any entry of a binding array) calls submitResponse. */
function isSubmitBinding(binding: unknown): boolean {
  if (Array.isArray(binding)) return binding.some(isSubmitBinding);
  if (binding === null || typeof binding !== "object") return false;
  const entry = binding as ActionBinding;
  return (
    SIDE_EFFECT_ACTIONS.has(entry.action) ||
    stepsCarrySubmit(entry.onSuccess) ||
    stepsCarrySubmit(entry.onError)
  );
}

/** The binding without its submitResponse entries, or undefined when none remain. */
function withoutSubmit(binding: Binding): Binding | undefined {
  if (Array.isArray(binding)) {
    const kept = binding.flatMap((entry) => {
      const stripped = withoutSubmit(entry);
      return stripped === undefined ? [] : Array.isArray(stripped) ? stripped : [stripped];
    });
    return kept.length === 0 ? undefined : kept;
  }
  if (SIDE_EFFECT_ACTIONS.has(binding.action)) return undefined;
  if (!stepsCarrySubmit(binding.onSuccess) && !stepsCarrySubmit(binding.onError)) return binding;
  return {
    ...binding,
    onSuccess: stepsWithoutSubmit(binding.onSuccess),
    onError: stepsWithoutSubmit(binding.onError),
  };
}

function confineRecord(
  record: Record<string, Binding>,
  allowed: (event: string) => boolean,
  label: string,
  key: string,
  warnings: string[],
): Record<string, Binding> {
  const next: Record<string, Binding> = {};
  for (const [event, binding] of Object.entries(record)) {
    if (!isSubmitBinding(binding) || allowed(event)) {
      next[event] = binding;
      continue;
    }
    const names = [...new Set(sideEffectActionNames(binding))];
    warnings.push(
      `${names.length > 0 ? names.join(", ") : "side-effect action"} removed from ${label} "${event}" on ${key}`,
    );
    const kept = withoutSubmit(binding);
    if (kept !== undefined) next[event] = kept;
  }
  return next;
}

/**
 * Removes every `submitResponse` binding that is not a Button's `on.press`.
 *
 * @param spec The parsed spec.
 * @returns The confined spec and the removal reasons.
 */
export function confineSubmitBindings(spec: Spec): ConfinedSubmit {
  const warnings: string[] = [];
  const elements: Record<string, UIElement> = {};
  for (const [key, element] of Object.entries(spec.elements)) {
    let next = element;
    if (element.watch !== undefined) {
      const watch = confineRecord(element.watch, () => false, "watch", key, warnings);
      next = { ...next, watch };
    }
    if (element.on !== undefined) {
      const on = confineRecord(
        element.on,
        (event) => element.type === "Button" && event === "press",
        "event",
        key,
        warnings,
      );
      next = { ...next, on };
    }
    elements[key] = next;
  }
  return { spec: warnings.length === 0 ? spec : { ...spec, elements }, warnings };
}
