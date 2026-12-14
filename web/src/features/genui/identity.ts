/**
 * Deterministic fence identity (pure, no heavy imports).
 *
 * Streamdown's CustomRendererProps carries no ordinal or AST offset, so a
 * fence is identified by where its text starts in the message. When the same
 * fence text appears twice in the message the two cannot be told apart - the
 * plan says they render as raw code rather than share interactive state -
 * hence null.
 */

/**
 * @param partKey The owning text part's stable key (its id, else its index).
 * @param messageText The whole message part text.
 * @param fenceText The fence's own text.
 * @returns A stable identity, or null when the fence cannot be told apart.
 */
export function resolveFenceIdentity(
  partKey: string,
  messageText: string,
  fenceText: string,
): string | null {
  // The rendered fence text may carry a trailing newline the message text does
  // not (the code element's children end with one); that is not a difference.
  const needle = fenceText.replace(/\n+$/, "");
  if (needle === "") return null;
  const first = messageText.indexOf(needle);
  if (first < 0) return null;
  if (messageText.indexOf(needle, first + 1) >= 0) return null;
  return `fence:${partKey}:${first}`;
}
