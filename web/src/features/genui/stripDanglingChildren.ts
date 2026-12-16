/**
 * Removes child references that point at elements the spec does not have.
 *
 * Only for SETTLED specs: while streaming, a parent can arrive before its
 * children (the parser's last-good merge fills them in later), so stripping
 * mid-stream would delete references that are about to become valid. On a
 * complete spec a dangling id is just console noise from the renderer -
 * it renders nothing for that child - so it is removed before rendering.
 *
 * Slots are deliberately out of scope (the contract covers `children`;
 * slot references are rarer and left for a later change).
 */
import type { Spec, UIElement } from "@json-render/core";

/**
 * @param spec The settled spec.
 * @returns The spec with dangling child ids removed - the SAME object when
 *   nothing was dangling, so callers can memoize on identity.
 */
export function stripDanglingChildren(spec: Spec): Spec {
  let changed = false;
  const elements: Record<string, UIElement> = {};
  for (const [key, element] of Object.entries(spec.elements)) {
    const children = element.children ?? [];
    const kept = children.filter((id) => spec.elements[id] !== undefined);
    if (kept.length === children.length) {
      elements[key] = element;
      continue;
    }
    changed = true;
    elements[key] = { ...element, children: kept };
  }
  return changed ? { ...spec, elements } : spec;
}
