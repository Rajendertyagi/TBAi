/**
 * Folding for the Browser action row.
 *
 * The row has one priority order (most useful first) and a measured available
 * width. When the actions do not fit, the trailing ones move into the `⋯`
 * overflow menu; the overflow trigger itself costs width, so it is reserved
 * before deciding how many actions stay visible.
 *
 * Pure on purpose: the component only measures the row and renders the two
 * lists, so folding is testable at any width without a layout engine.
 */

/** The minimum an action must expose to be folded. */
export interface FoldableAction {
  id: string;
  /** Approximate rendered width in px (icon button + gap). */
  width: number;
}

export interface FoldResult<T extends FoldableAction> {
  visible: T[];
  hidden: T[];
}

/**
 * Split `actions` into what stays in the row and what moves into overflow.
 *
 * - An unmeasured row (`availableWidth <= 0`) keeps everything visible: width
 *   0 is "not measured yet" (first paint, hidden pane), and hiding actions on
 *   a guess is worse than one frame of overflow before the observer reports.
 * - When everything fits, no overflow trigger is reserved.
 * - Otherwise the trigger width is reserved first, then actions are kept in
 *   order until the next one would not fit.
 */
export function foldActions<T extends FoldableAction>(
  actions: readonly T[],
  availableWidth: number,
  overflowWidth: number,
): FoldResult<T> {
  if (availableWidth <= 0) return { visible: [...actions], hidden: [] };
  const total = actions.reduce((sum, action) => sum + action.width, 0);
  if (total <= availableWidth) return { visible: [...actions], hidden: [] };

  const budget = availableWidth - overflowWidth;
  const visible: T[] = [];
  let used = 0;
  for (const action of actions) {
    if (used + action.width > budget) break;
    visible.push(action);
    used += action.width;
  }
  return { visible, hidden: actions.slice(visible.length) };
}
