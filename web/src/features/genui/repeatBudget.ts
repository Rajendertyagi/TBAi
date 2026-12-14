/**
 * Repeat expansion budget (pure).
 *
 * `repeat` mounts every item of a state array - there is no virtualization in
 * the renderer - so a 500-row generated table would mount 500 component trees.
 * The budget caps the array the renderer sees, BEFORE the first render (a
 * post-render cap would already have mounted them all).
 *
 * Trade-off (plan §10A item 11): legitimate large lists lose rows; the note
 * says so and the Raw view keeps the full source.
 */

import type { Spec } from "@json-render/core";

export interface RepeatNote {
  /** State path that was capped (the note's stable identity). */
  readonly path: string;
  readonly message: string;
}

export interface RepeatBudget {
  readonly spec: Spec;
  /** One note per capped array. */
  readonly notes: readonly RepeatNote[];
}

function pointerKeys(pointer: string): string[] {
  return pointer
    .split("/")
    .filter((raw) => raw !== "")
    .map((raw) => raw.replace(/~1/g, "/").replace(/~0/g, "~"));
}

function readPointer(root: Record<string, unknown>, pointer: string): unknown {
  let current: unknown = root;
  for (const key of pointerKeys(pointer)) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/**
 * Immutable pointer write with structural sharing.
 *
 * Only the nodes on the path are copied; every sibling keeps its identity, and
 * the input tree is NEVER mutated (the parser's last-good state is shared with
 * it and is read during render).
 */
function writePointer(
  root: Record<string, unknown>,
  pointer: string,
  value: unknown,
): Record<string, unknown> {
  const keys = pointerKeys(pointer);
  if (keys.length === 0) return root;
  // Array-aware and immutable: only the nodes on the path are copied, and an
  // array stays an array (a `/groups/0/items` write used to replace `groups`
  // with an object keyed "0").
  const write = (node: unknown, index: number): unknown => {
    const key = keys[index]!;
    const atEnd = index === keys.length - 1;
    if (Array.isArray(node)) {
      const copy = [...node];
      const position = Number(key);
      copy[position] = atEnd ? value : write(copy[position], index + 1);
      return copy;
    }
    const record: Record<string, unknown> =
      node !== null && typeof node === "object" ? (node as Record<string, unknown>) : {};
    return { ...record, [key]: atEnd ? value : write(record[key], index + 1) };
  };
  const result = write(root, 0);
  return result !== null && typeof result === "object" && !Array.isArray(result)
    ? (result as Record<string, unknown>)
    : root;
}

/**
 * Caps every repeated state array to `cap` items.
 *
 * Nested repeats whose `statePath` is an item expression (`{ $item: ... }`)
 * are NOT capped: the path is relative to each repeated item and needs the
 * render-time item scope this pure pass does not have. They stay bounded by
 * the parent array's cap (each parent item contributes its own array), and the
 * source caps bound the input text; the Raw view keeps everything.
 *
 * @param spec The parsed spec.
 * @param cap Maximum items one `repeat` may mount.
 * @returns The budgeted spec (structurally shared copy) and one note per capped array.
 */
export function applyRepeatBudget(spec: Spec, cap: number): RepeatBudget {
  let state: Record<string, unknown> = { ...((spec.state ?? {}) as Record<string, unknown>) };
  const notes: RepeatNote[] = [];
  for (const element of Object.values(spec.elements)) {
    const path = element.repeat?.statePath;
    if (path === undefined || typeof path !== "string") continue;
    const value = readPointer(state, path);
    if (!Array.isArray(value) || value.length <= cap) continue;
    state = writePointer(state, path, value.slice(0, cap));
    notes.push({ path, message: `showing first ${cap} of ${value.length} items` });
  }
  if (notes.length === 0) return { spec, notes };
  return { spec: { ...spec, state }, notes };
}
