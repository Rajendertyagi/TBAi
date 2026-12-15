import { createContext } from "react";

/**
 * The current block's submission receipt.
 *
 * Provided by `GenUIFence` from the per-block LRU entry, so a control card can
 * lock itself and show a compact "Submitted" summary even after a virtualized
 * remount. Reset State clears the entry, so the context goes back to idle.
 *
 * `submitted` means the answer was APPENDED (controls lock immediately);
 * `confirmed` means the reply completed. Only `confirmed` may show the
 * receipt text - an appended-but-failed send must never claim "Submitted".
 */
export interface SubmittedState {
  readonly submitted: boolean;
  readonly confirmed: boolean;
  /** The text that was added to the conversation, or null. */
  readonly summary: string | null;
}

export const SubmittedContext = createContext<SubmittedState>({
  submitted: false,
  confirmed: false,
  summary: null,
});
