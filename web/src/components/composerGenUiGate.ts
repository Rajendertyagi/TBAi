/**
 * Whether the Direct GenUI guidance controls are shown.
 *
 * Code mode never reads the Direct toggle - the OpenCode skill is its delivery
 * path - so the chip and the paperclip menu item are hidden there. Pure and
 * exported so the truth table is testable without a composer DOM harness.
 *
 * @param isCodeSurface True on an OpenCode chat surface.
 * @param showOpenCodeDraft True on a new-chat Code draft.
 * @returns True only when neither Code condition holds.
 */
export function genUiControlsVisible(isCodeSurface: boolean, showOpenCodeDraft: boolean): boolean {
  return !isCodeSurface && !showOpenCodeDraft;
}
