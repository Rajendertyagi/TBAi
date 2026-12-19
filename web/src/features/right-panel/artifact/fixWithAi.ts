/**
 * "Fix with AI" for the Artifact Console/Error drawer.
 *
 * The exact pattern of the Mermaid error card (commit e84e5c9) and the Browser
 * toolbar (`../browser/fixWithAi.ts`):
 *
 * - the prompt is built from the ACTIVE scope's data only: the artifact's own
 *   `ArtifactRef` and the latest console error of this rendered sandbox;
 * - dispatch goes through the send bridge (`useOneShotSend`) because the
 *   workbench is hoisted outside every chat runtime; the published send
 *   re-reads running / send-disabled / offline LIVE at click time;
 * - a synchronous ref guard in `useOneShotSend` stops a second dispatch in the
 *   same tick, before React could commit the disabled state;
 * - nothing is dispatched when the Artifact tab's scope is not the scope the
 *   workbench displays - a background scope can never receive this chat.
 */

import type { WorkspaceRef } from "@shared/workspaceRef";
import { useOneShotSend } from "../browser/fixWithAi";
import { artifactTabId, type ArtifactRef } from "../state/rightPanelStore";
import { workspaceRefKey } from "../state/scopeRef";
import { scopeKeyOf, useDisplayedWorkbenchScope } from "../state/useActiveWorkbenchScope";

/** The inputs of the pure prompt builder. */
export interface ArtifactFixPromptContext {
  /** The version the preview rendered. */
  ref: ArtifactRef;
  /** The latest console error / thrown error text. */
  error: string;
}

/**
 * The user prompt behind the drawer's Fix with AI.
 *
 * Pure and deterministic: it embeds the artifact reference and the exact error
 * text, and nothing from another scope (nothing else is passed in).
 */
export function buildArtifactFixPrompt({ ref, error }: ArtifactFixPromptContext): string {
  return [
    "An artifact preview reported a console error.",
    "",
    `Artifact: ${ref.conversationId} / ${ref.messageId} / ${ref.partId}`,
    `Error: ${error}`,
    "",
    "Fix the artifact source. It is the fenced block at that reference in the conversation; keep its intent and correct only what fails.",
  ].join("\n");
}

/** What the drawer needs from the runtime: the action and its gates. */
export interface ArtifactFixAction {
  /** The prompt for the latest error, or null when there is nothing to fix. */
  prompt: string | null;
  /** Undefined when the scope is not displayed or no chat can receive it. */
  fix: (() => boolean) | undefined;
  /** Render-time gates (running, send-disabled or offline). */
  disabled: boolean;
  /** This exact error was already dispatched. */
  sent: boolean;
}

export interface ArtifactFixInput {
  /** Selected version's ref, or null when the tab has none. */
  artifactRef: ArtifactRef | null;
  /** The scope owning this Artifact tab (the surface's scope). */
  scopeRef: WorkspaceRef | null;
  /** Latest console/error entry text, or null when none was captured. */
  error: string | null;
  /** Stable identity of that entry (its sequence), so one error sends once. */
  errorKey: string | null;
}

/**
 * Wire the drawer's Fix with AI to the displayed scope's chat.
 *
 * @param input The selected version, its scope, and the latest error entry.
 */
export function useArtifactFixAction(input: ArtifactFixInput): ArtifactFixAction {
  const { scope } = useDisplayedWorkbenchScope();
  const displayedKey = scopeKeyOf(scope);
  const artifactScopeKey = input.scopeRef ? workspaceRefKey(input.scopeRef) : null;
  // Active scope only: a tab from another scope is never a dispatch target.
  const active = artifactScopeKey !== null && artifactScopeKey === displayedKey;
  const { send, disabled, sentKey } = useOneShotSend(active ? displayedKey : null);

  const prompt =
    input.artifactRef && input.error
      ? buildArtifactFixPrompt({ ref: input.artifactRef, error: input.error })
      : null;
  const key =
    input.artifactRef && input.errorKey
      ? `${artifactTabId(input.artifactRef)}:${input.errorKey}`
      : null;

  const fix =
    active && send && prompt !== null && key !== null ? () => send(prompt, key) : undefined;

  return {
    prompt,
    fix,
    disabled: disabled || !active,
    sent: key !== null && sentKey === key,
  };
}
