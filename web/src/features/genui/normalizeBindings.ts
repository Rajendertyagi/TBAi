/**
 * Generic binding normalizer for GenUI specs.
 *
 * Owner: `web/src/features/genui/`. Pure and total: it never throws and never
 * mutates its input; every element in the result is a new object.
 * Untouched binding records and nested params objects are shared by reference, not deep-copied.
 *
 * Models emit bindings in several near-miss shapes (a bare action-name
 * string, action params as siblings of `action`, bindings misplaced under
 * `props.on` / `props.onPress`). This module folds those shapes into the
 * canonical `ActionBinding` form the renderer and `confineSubmitBindings`
 * understand, and reports what it had to do:
 *
 * - `binding-normalized`: a binding's shape changed (string -> object,
 *   sibling params folded, or a `props` binding moved to `element.on`).
 * - `binding-unknown-action`: an action name outside the app catalog
 *   (`GENUI_ACTION_NAMES`) and the schema's built-in actions. The binding is
 *   kept verbatim - never renamed, never dropped.
 * - `binding-conflict`: a hostile or ambiguous shape left untouched (or a
 *   `props` binding discarded because a higher-precedence binding for the
 *   same event already exists).
 *
 * `params` values are data, never bindings: they are never descended into,
 * so a params object carrying an `action` key stays untouched and unwarned.
 * `onSuccess` / `onError` entries are steps, not bindings: only their action
 * names are checked against the allowlist, they are never folded.
 */

import type { ActionBinding, UIElement } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { GENUI_ACTION_NAMES } from "@shared/genui/catalog";
import type { GenUIDiagnostic } from "./types";

/** Binding keys that are part of the canonical shape and are never folded. */
const RESERVED_BINDING_KEYS: ReadonlySet<string> = new Set([
  "params",
  "confirm",
  "onSuccess",
  "onError",
  "preventDefault",
]);

/** Cap on nested binding arrays, so hostile nesting cannot recurse forever. */
const MAX_BINDING_DEPTH = 8;

/** Every action name a binding may legitimately call. */
const KNOWN_ACTIONS: ReadonlySet<string> = new Set([
  ...GENUI_ACTION_NAMES,
  ...(schema.builtInActions ?? []).map((action) => action.name),
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Assigns an own enumerable property without invoking the `__proto__` setter. */
function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function warnUnknownAction(action: string, where: string, warnings: GenUIDiagnostic[]): void {
  if (KNOWN_ACTIONS.has(action)) return;
  warnings.push({
    code: "binding-unknown-action",
    message: `Unknown action "${action}" in ${where}`,
  });
}

function warnConflict(where: string, reason: string, warnings: GenUIDiagnostic[]): void {
  warnings.push({
    code: "binding-conflict",
    message: `${where}: ${reason}`,
  });
}

/**
 * Warns about step action names without touching the steps themselves.
 *
 * A step is a single `onSuccess` / `onError` entry (or each entry of such an
 * array). An object carrying an `action` gets the allowlist check only;
 * `navigate` / `set` steps carry no action and stay silent. A non-object
 * step is left untouched with one conflict.
 */
function warnSteps(steps: unknown, where: string, warnings: GenUIDiagnostic[]): void {
  if (steps === undefined) return;
  const list = Array.isArray(steps) ? steps : [steps];
  for (const step of list) {
    if (!isRecord(step)) {
      warnConflict(where, "step is not an object; left untouched", warnings);
      continue;
    }
    if (!Object.hasOwn(step, "action")) continue;
    const action = step.action;
    if (typeof action === "string") {
      warnUnknownAction(action, where, warnings);
    } else {
      warnConflict(where, "step action is not a string; left untouched", warnings);
    }
  }
}

interface NormalizedBinding {
  readonly value: unknown;
  /** Whether the binding's shape changed (the caller reports it once). */
  readonly changed: boolean;
}

/**
 * Normalizes one binding value (string, object, or array of bindings).
 *
 * Arrays keep their shape: each entry is a binding, normalized in place in
 * the new array. Objects without a string `action`, and values that are
 * neither string, object, nor array, are left untouched with one conflict.
 */
function normalizeBinding(
  value: unknown,
  where: string,
  warnings: GenUIDiagnostic[],
  depth: number,
): NormalizedBinding {
  if (depth > MAX_BINDING_DEPTH) {
    warnConflict(where, "binding nesting is too deep; left untouched", warnings);
    return { value, changed: false };
  }
  if (typeof value === "string") {
    warnUnknownAction(value, where, warnings);
    return { value: { action: value }, changed: true };
  }
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((entry) => {
      const normalized = normalizeBinding(entry, where, warnings, depth + 1);
      if (normalized.changed) changed = true;
      return normalized.value;
    });
    return { value: next, changed };
  }
  if (isRecord(value)) {
    const action = value.action;
    if (typeof action !== "string") {
      warnConflict(where, "binding has no string action; left untouched", warnings);
      warnSteps(value.onSuccess, where, warnings);
      warnSteps(value.onError, where, warnings);
      return { value, changed: false };
    }
    warnUnknownAction(action, where, warnings);
    warnSteps(value.onSuccess, where, warnings);
    warnSteps(value.onError, where, warnings);
    const siblings = Object.keys(value).filter(
      (key) => key !== "action" && !RESERVED_BINDING_KEYS.has(key),
    );
    if (Object.hasOwn(value, "params")) {
      if (siblings.length > 0) {
        warnConflict(
          where,
          `binding has both params and sibling keys (${siblings.join(", ")}); left untouched`,
          warnings,
        );
        return { value, changed: false };
      }
      return { value: { ...value }, changed: false };
    }
    if (siblings.length === 0) return { value: { ...value }, changed: false };
    const params: Record<string, unknown> = {};
    for (const key of siblings) setOwn(params, key, value[key]);
    const next: Record<string, unknown> = { action, params };
    for (const key of Object.keys(value)) {
      if (key !== "action" && key !== "params" && RESERVED_BINDING_KEYS.has(key)) {
        setOwn(next, key, value[key]);
      }
    }
    return { value: next, changed: true };
  }
  warnConflict(where, "binding is not a string, object, or array; left untouched", warnings);
  return { value, changed: false };
}

/** Normalizes every event binding of an `on` / `watch` record. */
function normalizeEventRecord(
  record: Record<string, unknown>,
  where: string,
  warnings: GenUIDiagnostic[],
): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [event, binding] of Object.entries(record)) {
    const eventWhere = `${where} "${event}"`;
    const normalized = normalizeBinding(binding, eventWhere, warnings, 0);
    if (normalized.changed) {
      warnings.push({
        code: "binding-normalized",
        message: `Normalized binding in ${eventWhere}`,
      });
    }
    setOwn(next, event, normalized.value);
  }
  return next;
}

/** Normalizes one element into a new object; the input is never mutated. */
function normalizeElement(key: string, element: UIElement, warnings: GenUIDiagnostic[]): UIElement {
  if (!isRecord(element)) return element;
  try {
    const result: UIElement = { ...element };
    const elementWhere = `element "${key}"`;

    let onRecord: Record<string, unknown> | null = null;
    if (element.on !== undefined) {
      if (isRecord(element.on)) {
        onRecord = normalizeEventRecord(element.on, `${elementWhere} on`, warnings);
      } else {
        warnConflict(`${elementWhere} on`, "on is not a record; left untouched", warnings);
      }
    }

    if (element.watch !== undefined) {
      if (isRecord(element.watch)) {
        result.watch = normalizeEventRecord(
          element.watch,
          `${elementWhere} watch`,
          warnings,
        ) as Record<string, ActionBinding | ActionBinding[]>;
      } else {
        warnConflict(`${elementWhere} watch`, "watch is not a record; left untouched", warnings);
      }
    }

    if (isRecord(element.props)) {
      const nextProps: Record<string, unknown> = { ...element.props };
      const hasPropsOn = Object.hasOwn(nextProps, "on");
      const hasPropsOnPress = Object.hasOwn(nextProps, "onPress");
      const propsOn = nextProps.on;
      const propsOnPress = nextProps.onPress;
      // Misplaced bindings never survive in props, whatever happens below.
      delete nextProps.on;
      delete nextProps.onPress;
      result.props = nextProps;

      if (hasPropsOn || hasPropsOnPress) {
        if (element.on !== undefined && onRecord === null) {
          warnConflict(
            `${elementWhere} props`,
            "props bindings cannot fold into a non-record on; discarded",
            warnings,
          );
        } else {
          const target: Record<string, unknown> = onRecord ?? {};
          let folded = false;
          if (hasPropsOn && propsOn !== undefined) {
            if (isRecord(propsOn)) {
              for (const [event, binding] of Object.entries(propsOn)) {
                const eventWhere = `${elementWhere} props.on "${event}"`;
                if (Object.hasOwn(target, event)) {
                  warnConflict(
                    eventWhere,
                    "collides with an existing binding; discarded",
                    warnings,
                  );
                  continue;
                }
                const normalized = normalizeBinding(binding, eventWhere, warnings, 0);
                setOwn(target, event, normalized.value);
                folded = true;
                warnings.push({
                  code: "binding-normalized",
                  message: `Moved binding from ${eventWhere} to element on`,
                });
              }
            } else {
              warnConflict(
                `${elementWhere} props.on`,
                "props.on is not a record; discarded",
                warnings,
              );
            }
          }
          if (hasPropsOnPress && propsOnPress !== undefined) {
            const eventWhere = `${elementWhere} props.onPress`;
            if (Object.hasOwn(target, "press")) {
              warnConflict(
                eventWhere,
                "collides with an existing press binding; discarded",
                warnings,
              );
            } else {
              const normalized = normalizeBinding(propsOnPress, eventWhere, warnings, 0);
              target.press = normalized.value;
              folded = true;
              warnings.push({
                code: "binding-normalized",
                message: `Moved binding from ${eventWhere} to element on "press"`,
              });
            }
          }
          if (folded || onRecord !== null) onRecord = target;
        }
      }
    }

    if (onRecord !== null) {
      result.on = onRecord as Record<string, ActionBinding | ActionBinding[]>;
    }
    return result;
  } catch {
    warnings.push({
      code: "binding-conflict",
      message: `Element "${key}" could not be normalized; left untouched`,
    });
    try {
      return { ...element };
    } catch {
      return element;
    }
  }
}

/**
 * Folds every element's bindings into canonical form.
 *
 * @param elements The parsed element map (never mutated).
 * @returns New element objects plus diagnostics. `binding-normalized` is
 *   emitted once per event value whose shape changed, not per array entry.
 *   Never throws.
 */
export function normalizeBindings(elements: Record<string, UIElement>): {
  elements: Record<string, UIElement>;
  warnings: GenUIDiagnostic[];
} {
  const warnings: GenUIDiagnostic[] = [];
  if (!isRecord(elements)) {
    warnings.push({
      code: "binding-conflict",
      message: "Elements are not a record; left untouched",
    });
    return { elements: {}, warnings };
  }
  const next: Record<string, UIElement> = {};
  let keys: string[];
  try {
    keys = Object.keys(elements);
  } catch {
    warnings.push({
      code: "binding-conflict",
      message: "Elements could not be enumerated; left untouched",
    });
    return { elements: next, warnings };
  }
  for (const key of keys) {
    const before = warnings.length;
    let element: UIElement | undefined;
    let readOk = false;
    try {
      element = elements[key];
      readOk = true;
      setOwn(next, key, normalizeElement(key, element, warnings));
    } catch {
      const message = `Element "${key}" could not be normalized; left untouched`;
      if (!warnings.slice(before).some((warning) => warning.message === message)) {
        warnings.push({ code: "binding-conflict", message });
      }
      if (readOk) setOwn(next, key, element as UIElement);
    }
  }
  return { elements: next, warnings };
}
