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

export interface RepeatBudget {
  readonly spec: Spec;
  /** Human notes for the capped arrays ("showing first 50 of 500"). */
  readonly notes: readonly string[];
}

function readPointer(root: Record<string, unknown>, pointer: string): unknown {
  let current: unknown = root;
  for (const raw of pointer.split("/")) {
    if (raw === "") continue;
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function writePointer(root: Record<string, unknown>, pointer: string, value: unknown): void {
  const keys = pointer
    .split("/")
    .filter((raw) => raw !== "")
    .map((raw) => raw.replace(/~1/g, "/").replace(/~0/g, "~"));
  if (keys.length === 0) return;
  let current: Record<string, unknown> = root;
  for (const key of keys.slice(0, -1)) {
    const next = current[key];
    if (next === null || typeof next !== "object" || Array.isArray(next)) return;
    current = next as Record<string, unknown>;
  }
  current[keys[keys.length - 1]!] = value;
}

/**
 * Caps every repeated state array to `cap` items.
 *
 * @param spec The parsed spec.
 * @param cap Maximum items one `repeat` may mount.
 * @returns The budgeted spec (a copy) and one note per capped array.
 */
export function applyRepeatBudget(spec: Spec, cap: number): RepeatBudget {
  const state: Record<string, unknown> = { ...((spec.state ?? {}) as Record<string, unknown>) };
  const notes: string[] = [];
  for (const element of Object.values(spec.elements)) {
    const path = element.repeat?.statePath;
    if (path === undefined) continue;
    const value = readPointer(state, String(path));
    if (!Array.isArray(value) || value.length <= cap) continue;
    writePointer(state, String(path), value.slice(0, cap));
    notes.push(`showing first ${cap} of ${value.length} items`);
  }
  if (notes.length === 0) return { spec, notes };
  return { spec: { ...spec, state }, notes };
}
