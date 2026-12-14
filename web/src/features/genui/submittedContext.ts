import { createContext } from "react";

/**
 * The current block's submission receipt.
 *
 * Provided by `GenUIFence` from the per-block LRU entry, so a control card can
 * lock itself and show a compact "Submitted" summary even after a virtualized
 * remount. Reset State clears the entry, so the context goes back to idle.
 */
export interface SubmittedState {
  readonly submitted: boolean;
  /** The text that was added to the conversation, or null. */
  readonly summary: string | null;
}

export const SubmittedContext = createContext<SubmittedState>({
  submitted: false,
  summary: null,
});
