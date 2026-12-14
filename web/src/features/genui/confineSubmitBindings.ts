/**
 * Keeps the app-owned `submitResponse` action on an explicit user press.
 *
 * The action appends an ordinary user message, so a spec that binds it to a
 * watcher or to an input's change event could send a message without the user
 * pressing anything. The handler cannot see how it was dispatched, so the
 * spec is confined BEFORE rendering: the action survives only on a Button's
 * `press` binding, and every other placement is removed and reported.
 */
import type { ActionBinding, Spec, UIElement } from "@json-render/core";

export const SUBMIT_ACTION = "submitResponse";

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
      (step as { action?: unknown }).action === SUBMIT_ACTION,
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
        (step as { action?: unknown }).action === SUBMIT_ACTION
      ),
  );
  if (kept.length === 0) return undefined as T;
  return (Array.isArray(steps) ? kept : kept[0]) as T;
}

/** Whether a binding (or any entry of a binding array) calls submitResponse. */
function isSubmitBinding(binding: unknown): boolean {
  if (Array.isArray(binding)) return binding.some(isSubmitBinding);
  if (binding === null || typeof binding !== "object") return false;
  const entry = binding as ActionBinding;
  return (
    entry.action === SUBMIT_ACTION ||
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
  if (binding.action === SUBMIT_ACTION) return undefined;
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
    warnings.push(`submitResponse removed from ${label} "${event}" on ${key}`);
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
