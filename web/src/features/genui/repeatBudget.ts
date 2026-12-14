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

import { getByPath, resolveRepeatStatePath, type Spec, type UIElement } from "@json-render/core";
import { immutableSetByPath } from "@json-render/core/store-utils";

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
  // Core's writer is array-aware, immutable and structurally sharing
  // (verified against the installed build: /groups/0/items keeps both arrays,
  // the source is unchanged and untouched branches keep identity). The local
  // implementation was a re-creation of exactly that.
  return immutableSetByPath(root, pointer, value);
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
/** Every child key of one element: positional children plus named slots. */
function childrenOf(element: UIElement | undefined): string[] {
  if (element === undefined) return [];
  return [...(element.children ?? []), ...Object.values(element.slots ?? {}).flat()];
}

/**
 * Resolves a repeat's array and the base path of its rows.
 *
 * A plain state pointer resolves from the top-level state. An item-relative
 * `{ $item: "field" }` goes through the OFFICIAL resolution
 * (`resolveRepeatStatePath` builds the absolute pointer from the enclosing
 * row's base path, so nested pointers like `nested/rows` work), then
 * `getByPath`.
 */
function repeatItems(
  state: Record<string, unknown>,
  path: unknown,
  basePath: string | null,
): { items: unknown[]; base: string } | null {
  if (typeof path === "string") {
    // The OFFICIAL resolver for plain pointers too (array indices via parseInt, its own empty-segment and escape rules).
    const value = getByPath(state, path);
    return Array.isArray(value) ? { items: value, base: path } : null;
  }
  if (path === null || typeof path !== "object" || basePath === null) return null;
  const field = (path as { $item?: unknown }).$item;
  if (typeof field !== "string") return null;
  const pointer = resolveRepeatStatePath({ $item: field }, basePath);
  if (pointer === undefined) return null;
  const value = getByPath(state, pointer);
  return Array.isArray(value) ? { items: value, base: pointer } : null;
}

const MAX_WALK_DEPTH = 64;

/**
 * Counts element instances, stopping as soon as the budget is exceeded.
 *
 * The pricing itself must not become the unbounded work the budget exists to
 * prevent: nested string-path repeats re-read the same array, so a full
 * expansion is exponential in depth. `left` decrements per counted instance
 * and `overflow` proves "more than the remaining budget" without finishing.
 */
interface PriceBudget {
  left: number;
  overflow: boolean;
}

/** Element instances one element contributes, with its own repeat expanded. */
function instancesUnder(
  spec: Spec,
  state: Record<string, unknown>,
  key: string,
  basePath: string | null,
  depth: number,
  budget: PriceBudget,
): number {
  if (budget.overflow) return 0;
  if (depth > MAX_WALK_DEPTH) {
    // Depth exhaustion is not free: it means "more than we can prove fits",
    // so the caller must treat the repeat as over budget (it truncates).
    budget.overflow = true;
    return 0;
  }
  const element = spec.elements[key];
  if (element === undefined) return 0;
  budget.left -= 1;
  if (budget.left < 0) {
    budget.overflow = true;
    return 0;
  }
  return 1 + instancesUnderChildren(spec, state, element, basePath, depth, budget);
}

/** Element instances rendered UNDER one element (its repeat expanded). */
function instancesUnderChildren(
  spec: Spec,
  state: Record<string, unknown>,
  element: UIElement,
  basePath: string | null,
  depth: number,
  budget: PriceBudget,
): number {
  if (budget.overflow) return 0;
  if (depth > MAX_WALK_DEPTH) {
    // Depth exhaustion is not free: it means "more than we can prove fits",
    // so the caller must treat the repeat as over budget (it truncates).
    budget.overflow = true;
    return 0;
  }
  const children = element.children ?? [];
  const slots = Object.values(element.slots ?? {}).flat();
  const repeated = element.repeat ? repeatItems(state, element.repeat.statePath, basePath) : null;
  let total = 0;
  if (repeated !== null && repeated.items.length > 0) {
    // Only `children` render inside each repeat scope; the container's named
    // slots render ONCE outside it (RepeatScopeProvider wraps children only).
    for (const slot of slots)
      total += instancesUnder(spec, state, slot, basePath, depth + 1, budget);
    repeated.items.forEach((_item, index) => {
      if (budget.overflow) return;
      const rowBase = `${repeated.base}/${index}`;
      for (const child of children) {
        total += instancesUnder(spec, state, child, rowBase, depth + 1, budget);
        if (budget.overflow) return;
      }
    });
    return total;
  }
  for (const child of [...children, ...slots]) {
    total += instancesUnder(spec, state, child, basePath, depth + 1, budget);
    if (budget.overflow) return total;
  }
  return total;
}

/**
 * Caps every repeated state array to `cap` items AND the whole spec to an
 * aggregate rendered-node budget.
 *
 * The aggregate pass walks repeats outermost-first in document order. For
 * each one it counts the element instances its expansion mounts (nested
 * repeats multiply; `$item` paths resolve inside each parent item), charges
 * them against `maxRenderedNodes`, and truncates the backing array to what
 * still fits. A nested `$item` repeat needs no write of its own: its cost was
 * already charged inside its parent, so truncating the parent bounds it too.
 *
 * @param spec The parsed spec.
 * @param cap Maximum items one `repeat` may mount.
 * @param maxRenderedNodes Aggregate element-instance budget for all repeats.
 * @returns The budgeted spec (structurally shared copy) and one note per capped array.
 */
export function applyRepeatBudget(
  spec: Spec,
  cap: number,
  maxRenderedNodes = Number.POSITIVE_INFINITY,
): RepeatBudget {
  let state: Record<string, unknown> = { ...((spec.state ?? {}) as Record<string, unknown>) };
  const notes: RepeatNote[] = [];
  // Only REACHABLE repeats may truncate shared state: an unused last-good
  // element can reference the same array a visible component reads for another
  // purpose. The walk is the same rule as `reachableElements` in parseSpec.ts
  // (children and named slots, cycle guard).
  const reachable = new Set<string>();
  const queue: string[] = [spec.root];
  while (queue.length > 0) {
    const key = queue.pop();
    if (key === undefined || reachable.has(key)) continue;
    reachable.add(key);
    queue.push(...childrenOf(spec.elements[key]));
  }
  for (const [key, element] of Object.entries(spec.elements)) {
    if (!reachable.has(key)) continue;
    const path = element.repeat?.statePath;
    if (path === undefined || typeof path !== "string") continue;
    // The OFFICIAL resolver for plain pointers too (array indices via parseInt, its own empty-segment and escape rules).
    const value = getByPath(state, path);
    if (!Array.isArray(value) || value.length <= cap) continue;
    state = writePointer(state, path, value.slice(0, cap));
    notes.push({ path, message: `showing first ${cap} of ${value.length} items` });
  }

  // Aggregate budget: one shared counter, outermost repeat first, siblings in
  // document order. Each row is priced EXACTLY (its own subtree, nested
  // repeats included); a kept row is never charged again, and the walk does
  // not descend into a repeat it already priced - so nothing is double-counted.
  let remaining = maxRenderedNodes;
  /**
   * Exact cost of one row, or `overflow` when it provably exceeds what is left
   * (the pricing stops instead of expanding the whole subtree). Overflow is a
   * separate signal because with an unbounded budget `remaining + 1` would not
   * exceed `remaining`.
   */
  const priceOneRow = (
    children: readonly string[],
    row: { basePath: string },
    remaining: number,
  ): { price: number; overflow: boolean } => {
    const budget: PriceBudget = { left: remaining, overflow: false };
    let total = 0;
    for (const child of children) {
      total += instancesUnder(spec, state, child, row.basePath, 0, budget);
      if (budget.overflow) return { price: total, overflow: true };
    }
    return { price: total, overflow: false };
  };

  // Rendered references per element: a shared repeat mounts once per
  // reference, so its rows are charged per OCCURRENCE while the backing array
  // is still written once. Bounded: a multiplier above the reference cap is
  // clamped (a spec that extreme is truncated to nothing anyway).
  const MAX_REFERENCES = 1000;
  /** Bound on walk steps: the counts saturate, so deeper work proves nothing. */
  const MAX_COUNT_STEPS = 100_000;
  const occurrences = new Map<string, number>();
  // An ANCESTOR STACK cuts cycles only: a shared element reached from two
  // branches is a DAG edge the renderer mounts twice, so it must count twice.
  const ancestors = new Set<string>();
  let steps = 0;
  const countReferences = (key: string, multiplier: number, depth: number): void => {
    if (depth > MAX_WALK_DEPTH || steps >= MAX_COUNT_STEPS || ancestors.has(key)) return;
    steps += 1;
    const capped = Math.min(multiplier, MAX_REFERENCES);
    occurrences.set(key, Math.min(MAX_REFERENCES, (occurrences.get(key) ?? 0) + capped));
    const element = spec.elements[key];
    if (element === undefined) return;
    ancestors.add(key);
    const items = element.repeat ? repeatItems(state, element.repeat.statePath, null) : null;
    // Children render once per ROW (an empty repeat renders none); named slots
    // render once per CONTAINER reference (RepeatScopeProvider wraps children
    // only). Counts saturate at MAX_REFERENCES; the step bound below may stop
    // a pathological DAG walk early, which can only UNDER-count (the safer
    // direction: an element then falls back to one reference).
    const rowMultiplier = items !== null ? capped * items.items.length : capped;
    for (const child of element.children ?? []) {
      countReferences(child, rowMultiplier, depth + 1);
    }
    for (const slot of Object.values(element.slots ?? {}).flat()) {
      countReferences(slot, capped, depth + 1);
    }
    ancestors.delete(key);
  };
  if (spec.root !== undefined) countReferences(spec.root, 1, 0);

  const processRepeat = (key: string): void => {
    const element = spec.elements[key];
    const path = element?.repeat?.statePath;
    if (element === undefined || typeof path !== "string") return;
    const repeated = repeatItems(state, path, null);
    const items = repeated?.items ?? null;
    // How many rendered places mount this repeat: each one pays for the rows.
    const references = Math.max(1, occurrences.get(key) ?? 1);
    if (items !== null && items.length > 0) {
      const children = element.children ?? [];
      const share = Number.isFinite(remaining)
        ? Math.floor(remaining / references)
        : Number.POSITIVE_INFINITY;
      let kept = 0;
      for (let index = 0; index < items.length; index += 1) {
        const row = { basePath: `${path}/${index}` };
        // Prefix-only: a row that does not fit ends the list - later rows are
        // never reordered ahead of it.
        const { price, overflow } = priceOneRow(children, row, share);
        if (overflow || references * price > remaining) break;
        remaining -= references * price;
        kept += 1;
      }
      if (kept < items.length) {
        state = writePointer(state, path, items.slice(0, kept));
        notes.push({ path, message: `showing first ${kept} of ${items.length} items` });
      }
    }
    // The container renders once and its named slots render OUTSIDE the
    // repeated children, AFTER them: independent content whose own repeats are
    // processed here too, even when there were no rows. Static slot content is
    // bounded by the element and source caps, not this aggregate pass.
    for (const slot of Object.values(element.slots ?? {}).flat()) visit(slot);
  };

  // Only OUTERMOST repeats are processed: a nested repeat's cost is inside
  // its ancestor's row price, so truncating the ancestor bounds it too.
  //
  // The guard is an ANCESTOR STACK, not a global seen set: a shared element
  // reachable from two branches is a DAG edge the renderer mounts twice (and
  // the pricing above already counts per occurrence), so only a cycle - the
  // same key under itself - is cut. A repeat's array is truncated once.
  const processed = new Set<string>();
  const stack = new Set<string>();
  const visit = (key: string): void => {
    if (stack.has(key)) return;
    stack.add(key);
    const element = spec.elements[key];
    if (element !== undefined) {
      if (element.repeat) {
        if (!processed.has(key)) {
          processed.add(key);
          processRepeat(key);
        }
      } else {
        for (const child of childrenOf(element)) visit(child);
      }
    }
    stack.delete(key);
  };
  if (spec.root !== undefined) visit(spec.root);

  if (notes.length === 0) return { spec, notes };
  return { spec: { ...spec, state }, notes };
}
