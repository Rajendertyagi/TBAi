/**
 * JSON preview formatting: pretty-print when the source parses, then apply a
 * display budget.
 *
 * An artifact's JSON fence is model output and may be invalid (mid-edit,
 * deliberately partial). It is never "fixed": invalid JSON is shown verbatim
 * with a note, because silently displaying a repaired document would present
 * content the conversation does not contain. The budget bounds the DOM, not
 * the source - Code view still carries the exact fence text.
 */

import { boundText, type BoundedText } from "../../../lib/text-budget";
import { ARTIFACT_JSON_MAX_CHARS, ARTIFACT_JSON_MAX_LINES } from "./limits";

export interface FormattedArtifactJson {
  /** The bounded text to paint and what the bound removed. */
  bounded: BoundedText;
  /** False when the source did not parse: `bounded` then holds the raw text. */
  valid: boolean;
}

/**
 * Format one JSON fence for display.
 *
 * @param source The fence body exactly as stored.
 * @returns The bounded display text, its omission, and whether it parsed.
 */
export function formatArtifactJson(source: string): FormattedArtifactJson {
  let text = source;
  let valid = true;
  try {
    text = JSON.stringify(JSON.parse(source), null, 2);
  } catch {
    valid = false;
  }
  return {
    bounded: boundText(text, {
      maxChars: ARTIFACT_JSON_MAX_CHARS,
      maxLines: ARTIFACT_JSON_MAX_LINES,
    }),
    valid,
  };
}
