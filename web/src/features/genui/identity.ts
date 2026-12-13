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
 * @param messageText The whole message part text.
 * @param fenceText The fence's own text.
 * @returns A stable identity, or null when the fence cannot be told apart.
 */
export function resolveFenceIdentity(messageText: string, fenceText: string): string | null {
  const first = messageText.indexOf(fenceText);
  if (first < 0) return null;
  if (messageText.indexOf(fenceText, first + 1) >= 0) return null;
  return `fence:${first}`;
}
