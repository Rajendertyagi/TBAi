/**
 * Empty-shell pruning for streaming specs.
 *
 * A hole in a streamed spec renders as a stray bordered box. Empty Card /
 * Stack / Grid shells are therefore hidden while streaming; they come back as
 * soon as their content arrives. The Raw view always keeps the original spec.
 */

import type { Spec } from "@json-render/core";

const SHELL_TYPES = new Set(["Card", "Stack", "Grid"]);

/** Prop names that make a shell worth keeping even with no children. */
const CONTENT_PROPS = ["title", "description", "text", "value", "label"] as const;

/**
 * Removes empty Card/Stack/Grid shells.
 *
 * Bottom-up and order-independent: a shell counts as content when it - or
 * anything below it - carries text, slots, or a non-shell descendant, so the
 * result cannot depend on the element map's iteration order. Cycles are
 * guarded. References to removed shells are dropped from their parents.
 *
 * @param spec The current spec.
 * @returns The spec without empty shells.
 */
export function pruneEmptyShells(spec: Spec): Spec {
  const elements: Spec["elements"] = { ...spec.elements };
  const contentCache = new Map<string, boolean>();

  const hasContent = (key: string, seen: Set<string>): boolean => {
    const cached = contentCache.get(key);
    if (cached !== undefined) return cached;
    if (seen.has(key)) return false;
    seen.add(key);
    const element = elements[key];
    if (element === undefined) return false;
    let result = !SHELL_TYPES.has(element.type);
    if (!result) {
      const props = element.props as Record<string, unknown>;
      result = CONTENT_PROPS.some(
        (name) => props[name] !== undefined && props[name] !== null && props[name] !== "",
      );
    }
    if (!result) result = Object.keys(element.slots ?? {}).length > 0;
    if (!result) result = (element.children ?? []).some((child) => hasContent(child, seen));
    contentCache.set(key, result);
    return result;
  };

  const originalKeys = Object.keys(spec.elements);
  for (const key of originalKeys) {
    if (key === spec.root) continue;
    if (!SHELL_TYPES.has(elements[key]?.type ?? "")) continue;
    if (!hasContent(key, new Set())) delete elements[key];
  }

  const removed = new Set(originalKeys.filter((key) => elements[key] === undefined));
  if (removed.size > 0) {
    for (const [key, element] of Object.entries(elements)) {
      let next = element;
      if (element.children) {
        const kept = element.children.filter((child) => !removed.has(child));
        if (kept.length !== element.children.length) next = { ...next, children: kept };
      }
      if (element.slots) {
        let changed = false;
        const slots: Record<string, string[]> = {};
        for (const [name, refs] of Object.entries(element.slots)) {
          const kept = refs.filter((ref) => !removed.has(ref));
          if (kept.length !== refs.length) changed = true;
          slots[name] = kept;
        }
        if (changed) next = { ...next, slots };
      }
      elements[key] = next;
    }
  }
  return { ...spec, elements };
}
