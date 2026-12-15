import { createContext } from "react";

/**
 * The current block's submission state for control locking.
 *
 * Provided by `GenUIFence` from the per-block LRU entry, so a control card can
 * lock itself after a virtualized remount. Reset State clears the entry, so
 * the context goes back to idle. `submitted` means the answer was APPENDED
 * (controls lock immediately). The combined receipt text is rendered once by
 * the fence footer on confirmed success - never per card.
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
