/**
 * Explicit states of the Artifact surface: loading, unavailable and error.
 *
 * Every state is named, never a blank pane: an unavailable ref says WHICH
 * reason the resolver reported (and carries the ref, so a stale tab is
 * diagnosable without silently dropping it), and a failed read is distinct
 * from a missing source - a fetch failure is not an authoritative "gone".
 */

import type { ReactNode } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { rightPanelConfig } from "../config";
import type { ArtifactErrorReason, ArtifactUnavailableReason } from "../state/artifactSource";
import type { ArtifactRef } from "../state/rightPanelStore";

/** The ref as one compact, selectable line. */
function RefLine({ version }: { version: ArtifactRef }) {
  return (
    <span
      data-testid="artifact-unavailable-ref"
      data-conversation-id={version.conversationId}
      data-message-id={version.messageId}
      data-part-id={version.partId}
      title={`${version.conversationId} / ${version.messageId} / ${version.partId}`}
      className="max-w-full truncate rounded-md border border-border/60 bg-muted/30 px-2 py-1 font-mono text-2xs text-muted-foreground"
    >
      {version.conversationId} / {version.messageId} / {version.partId}
    </span>
  );
}

/** The card chrome shared by the three states. */
function StateCard({
  testId,
  role,
  children,
}: {
  testId: string;
  role?: "status" | "alert";
  children: ReactNode;
}) {
  return (
    <div
      data-testid={testId}
      role={role}
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center"
    >
      {children}
    </div>
  );
}

/** The selected version is being read. */
export function ArtifactLoadingState() {
  return (
    <StateCard testId="artifact-loading" role="status">
      <Loader2 aria-hidden="true" className="size-5 animate-spin text-muted-foreground/60" />
      <p className="text-xs text-muted-foreground">{rightPanelConfig.copy.artifactLoading}</p>
    </StateCard>
  );
}

/** The ref no longer resolves; the reason says which entity is missing. */
export function ArtifactUnavailableState({
  reason,
  version,
}: {
  reason: ArtifactUnavailableReason;
  version: ArtifactRef;
}) {
  return (
    <StateCard testId="artifact-unavailable" role="alert">
      <AlertTriangle aria-hidden="true" className="size-5 text-muted-foreground/60" />
      <h2 className="text-sm font-medium text-foreground">
        {rightPanelConfig.copy.artifactUnavailable}
      </h2>
      <p
        data-testid="artifact-unavailable-reason"
        data-reason={reason}
        className="max-w-80 text-xs text-muted-foreground"
      >
        {rightPanelConfig.copy.artifactUnavailableReasons[reason]}
      </p>
      <RefLine version={version} />
    </StateCard>
  );
}

/** Reading the source failed (as opposed to the ref being stale). */
export function ArtifactErrorState({
  reason,
  onRetry,
}: {
  reason: ArtifactErrorReason;
  onRetry: () => void;
}) {
  return (
    <StateCard testId="artifact-error" role="alert">
      <AlertTriangle aria-hidden="true" className="size-5 text-muted-foreground/60" />
      <p
        data-testid="artifact-error-reason"
        data-reason={reason}
        className="max-w-80 text-xs text-muted-foreground"
      >
        {rightPanelConfig.copy.artifactErrorReasons[reason]}
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="rounded-md border border-border/60 bg-background px-2 py-1 text-xs text-foreground outline-none transition-colors duration-150 hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring"
      >
        {rightPanelConfig.copy.artifactRetry}
      </button>
    </StateCard>
  );
}
