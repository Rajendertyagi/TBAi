import { toolsConfig } from "@/config/tools";
import { boundText, type OmittedContent } from "@/lib/text-budget";

/**
 * The universal code-fence budget (pure bound; Phase 2 extraction).
 *
 * Moved out of the retired `code-budget.tsx` so the bound has no
 * `react-shiki` dependency: the Streamdown `SyntaxHighlighter` imports it
 * here, and Phase 5 can delete the old shiki stack without stranding the
 * bound. The rule itself (trailing-newline and surrogate handling) lives
 * in `lib/text-budget.ts`, shared with tool result bodies; this module is
 * the fence-shaped front door naming its own limits.
 *
 * Head-only, not head+tail: a truncated code fence is read from the top.
 * The budget is PER FENCE (like every other budget here): N fences cost
 * up to N × the budget, deterministically.
 *
 * Only the highlighter is bounded, never the `code` the adapter hands to
 * `CodeHeader`, so the language label and copy button keep working on the
 * complete fence.
 */

/** The bounded payload plus what was dropped, so the UI can say so honestly. */
export interface BoundedCodeFence {
  /** What the highlighter may receive. Never larger than the budget. */
  readonly code: string;
  /** True when `code` is not the whole fence. */
  readonly truncated: boolean;
  /** What the bound removed. Never both-zero while `truncated` is true. */
  readonly omitted: OmittedContent;
}

/**
 * Applies the code-fence budget to a fence's text.
 *
 * A fence at or under both limits is returned UNCHANGED, byte for byte.
 *
 * @param code - The fence's full text.
 * @returns The bounded text and exactly what the bound removed.
 */
export function boundCodeFence(code: string): BoundedCodeFence {
  const { codeBlockMaxLines, codeBlockMaxChars } = toolsConfig.limits;
  const { text, truncated, omitted } = boundText(code, {
    maxLines: codeBlockMaxLines,
    maxChars: codeBlockMaxChars,
  });
  return { code: text, truncated, omitted };
}
