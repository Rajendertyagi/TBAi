/**
 * Resolve one Artifact version into a render state.
 *
 * The resolver (`resolveArtifactSource`, P4a-0) is the only reader of the
 * source; this hook adds React lifecycle: it re-resolves when the selected
 * version changes, drops a stale answer when the ref changed mid-flight, and
 * offers an explicit retry for the error state. A resolved source is never
 * kept in a store - it is this mount's render state, re-read from the
 * conversation every time.
 */

import { useEffect, useState } from "react";
import {
  resolveArtifactSource,
  type ArtifactErrorReason,
  type ArtifactSourceResult,
  type ArtifactUnavailableReason,
} from "../state/artifactSource";
import type { ArtifactRef } from "../state/rightPanelStore";

/** The render state of the selected version. */
export type ArtifactSourceState =
  | { status: "loading" }
  | {
      status: "ok";
      kind: Extract<ArtifactSourceResult, { status: "ok" }>["kind"];
      language: string;
      source: string;
      /** The source is still arriving: actions that need final text are held. */
      streaming: boolean;
    }
  | { status: "unavailable"; reason: ArtifactUnavailableReason }
  | { status: "error"; reason: ArtifactErrorReason };

/** How a caller resolves a ref; the surface's test seam injects a fake. */
export type ArtifactSourceResolver = (ref: ArtifactRef) => Promise<ArtifactSourceResult>;

export interface ArtifactSourceHandle {
  state: ArtifactSourceState;
  /** Re-run the resolution (the error state's Retry). */
  retry: () => void;
}

/**
 * Resolve `ref` and track its state.
 *
 * @param ref The selected version, or null when the tab has none.
 * @param resolve The resolver; defaults to the feature-owned one.
 */
export function useArtifactSource(
  ref: ArtifactRef | null,
  resolve: ArtifactSourceResolver = resolveArtifactSource,
): ArtifactSourceHandle {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<ArtifactSourceState>({ status: "loading" });
  const conversationId = ref?.conversationId ?? null;
  const messageId = ref?.messageId ?? null;
  const partId = ref?.partId ?? null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is not read in the body on purpose - it is the re-trigger. Retry has no other observable input to change, and removing it would make the Retry button a no-op.
  useEffect(() => {
    if (conversationId === null || messageId === null || partId === null) {
      setState({ status: "unavailable", reason: "part_missing" });
      return;
    }
    let cancelled = false;
    setState({ status: "loading" });
    const target: ArtifactRef = { conversationId, messageId, partId };
    void resolve(target).then(
      (result) => {
        if (cancelled) return;
        setState(
          result.status === "ok"
            ? {
                status: "ok",
                kind: result.kind,
                language: result.language,
                source: result.source,
                streaming: result.streaming === true,
              }
            : result,
        );
      },
      () => {
        // The contract says the resolver never throws; a broken injected one
        // still must not leave the surface loading forever.
        if (!cancelled) setState({ status: "error", reason: "fetch_failed" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [conversationId, messageId, partId, attempt, resolve]);

  return { state, retry: () => setAttempt((value) => value + 1) };
}
