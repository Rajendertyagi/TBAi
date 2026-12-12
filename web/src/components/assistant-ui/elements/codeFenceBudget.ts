import { toolsConfig } from "@/config/tools";
import { boundText, type OmittedContent } from "@/lib/text-budget";

/**
 * The universal code-fence budget (pure bound; Phase 2 extraction).
 *
 * Moved out of the retired `code-budget.tsx` so the bound has no
 * legacy-highlighter dependency: the code dispatcher (`streamdownCode.tsx`)
 * applies it BEFORE the native Streamdown code component tokenizes. The
 * rule itself (trailing-newline and surrogate handling) lives in
 * `lib/text-budget.ts`, shared with tool result bodies; this module is
 * the fence-shaped front door naming its own limits.
 *
 * Head-only, not head+tail: a truncated code fence is read from the top.
 * The budget is PER FENCE (like every other budget here): N fences cost
 * up to N × the budget, deterministically.
 *
 * The bound covers the text the NATIVE code block receives, header copy
 * included: the adapter that used to hand `CodeHeader` the complete fence is
 * gone. The dispatcher keeps the full fence and offers "Copy full" for it, so
 * the whole fence is still reachable from the UI.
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
