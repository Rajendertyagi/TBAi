/**
 * The settle-pass decision (pure).
 *
 * Extracted so the gate is provable without reproducing a frame race in a
 * DOM test: the stale-throttle case is exactly the bug (the pass would
 * validate a source that is not the one rendered and record the final one as
 * settled, so the real pass never runs).
 */

export interface SettlePassInput {
  /** The source the parser actually rendered (frame-throttled). */
  readonly throttledSource: string;
  /** The latest fence source. */
  readonly source: string;
  /** The fence is still streaming. */
  readonly isIncomplete: boolean;
  /** The source the last settle pass validated, if any. */
  readonly lastSettledSource: string | null;
}

/**
 * Whether the settle pass may run now: the fence is complete, the throttle has
 * caught up with the latest source, and that source was not settled already.
 *
 * @param input The current decision inputs.
 * @returns True when the pass may run.
 */
export function shouldRunSettlePass(input: SettlePassInput): boolean {
  if (input.isIncomplete) return false;
  if (input.throttledSource !== input.source) return false;
  return input.lastSettledSource !== input.source;
}
