/**
 * The Pop out / Update current artifact row under a chat code fence.
 *
 * Rendering only: {@link useArtifactFenceActions} owns the rules, this row owns
 * the disabled affordances. A streaming fence keeps both buttons visible but
 * disabled with the reason in the title - hiding them would make the fence's
 * actions appear mid-stream as if by magic.
 */

import type { FC } from "react";
import { cn } from "../../../lib/utils";
import { rightPanelConfig } from "../config";
import type { ArtifactFenceIdentity } from "../state/artifactIdentity";
import { useArtifactFenceActions } from "./chatArtifactActions";

const copy = rightPanelConfig.copy;

const ACTION_CLASS =
  "rounded px-1.5 py-0.5 text-2xs text-muted-foreground outline-none transition-colors duration-150 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40";

export interface ArtifactFenceActionsProps {
  /** The enclosing fence's claimed identity, or null outside chat markdown. */
  identity: ArtifactFenceIdentity | null;
  /** Fence info language (drives whether an Artifact exists at all). */
  language: string;
  /** The fence is still streaming: both actions are disabled. */
  streaming: boolean;
  className?: string;
}

export const ArtifactFenceActions: FC<ArtifactFenceActionsProps> = ({
  identity,
  language,
  streaming,
  className,
}) => {
  const { popOut, updateCurrent, disabledReason } = useArtifactFenceActions({
    identity,
    language,
    streaming,
  });
  if (!popOut && !updateCurrent) return null;
  return (
    <div
      role="group"
      aria-label={copy.artifactFenceActions}
      data-testid="artifact-fence-actions"
      data-streaming={streaming ? "true" : undefined}
      className={cn("flex items-center gap-1", className)}
    >
      <button
        type="button"
        data-testid="artifact-fence-pop-out"
        disabled={streaming}
        title={disabledReason ?? copy.popOutArtifact}
        onClick={popOut}
        className={ACTION_CLASS}
      >
        {copy.popOutArtifact}
      </button>
      <button
        type="button"
        data-testid="artifact-fence-update"
        disabled={streaming}
        title={disabledReason ?? copy.updateCurrentArtifact}
        onClick={updateCurrent}
        className={ACTION_CLASS}
      >
        {copy.updateCurrentArtifact}
      </button>
    </div>
  );
};
