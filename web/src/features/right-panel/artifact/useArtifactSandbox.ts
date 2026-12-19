/**
 * Sandbox lifecycle for one Artifact preview.
 *
 * Owns the single `<iframe>`'s document and the bridge log, so the surface can
 * drive the toolbar (Reload, Console) without owning any of the mechanics:
 *
 * - The document is rebuilt from the resolved source through the one harness
 *   builder, with a FRESH per-render token each time. React never gets a new
 *   `key`: a version switch or Reload updates the same iframe's `srcdoc`.
 * - While the next version resolves, the last document (and therefore the
 *   same iframe, with its running page state) stays mounted instead of
 *   flashing back to a loading card. It is dropped as soon as the ref is
 *   unavailable or the source is not sandboxable.
 * - Messages are accepted only from this iframe's live `contentWindow` and
 *   only with the current token (`artifactBridge.ts`); the sandbox's opaque
 *   origin is never consulted.
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import {
  appendArtifactBridgeEntry,
  EMPTY_ARTIFACT_BRIDGE_LOG,
  parseArtifactBridgeMessage,
  type ArtifactBridgeLog,
} from "./artifactBridge";
import {
  buildArtifactHarness,
  createArtifactBridgeToken,
  isSandboxedArtifactKind,
  type ArtifactHarnessDocument,
} from "./artifactHarness";
import { ARTIFACT_SRCDOC_MAX_CHARS } from "./limits";
import type { ArtifactSourceState } from "./useArtifactSource";

/** The last resolved source the sandbox rendered, kept across a load. */
interface SandboxSource {
  kind: "html" | "svg";
  source: string;
  language: string;
}

export interface ArtifactSandboxHandle {
  /** Attach to the iframe; the bridge reads its live `contentWindow`. */
  iframeRef: RefObject<HTMLIFrameElement | null>;
  /** The document currently assigned to the iframe, or null. */
  srcdoc: string | null;
  /** The sandboxed kind (sticky across a load), or null. */
  kind: "html" | "svg" | null;
  /** The source in the sandbox (sticky across a load), or null. */
  source: string | null;
  /** Fence language of `source` (for Code view beside it). */
  language: string;
  /** Whether a sandboxable artifact is selected: the iframe host renders. */
  active: boolean;
  /** The source exceeds the srcDoc budget: the note renders, no iframe. */
  oversized: boolean;
  log: ArtifactBridgeLog;
  /** Rebuild the harness with a fresh token (the Reload action). */
  reload: () => void;
  /** Drop the captured console/error entries. */
  clearLog: () => void;
}

/** The resolved source when it is sandboxable, else null. */
function sandboxSourceOf(state: ArtifactSourceState): SandboxSource | null {
  if (state.status !== "ok" || !isSandboxedArtifactKind(state.kind)) return null;
  return { kind: state.kind, source: state.source, language: state.language };
}

/** Same value, same object - keeps the sticky effect from re-rendering. */
function sameSandboxSource(a: SandboxSource | null, b: SandboxSource | null): boolean {
  if (a === null || b === null) return a === b;
  return a.kind === b.kind && a.source === b.source && a.language === b.language;
}

/**
 * Track the sandbox for one Artifact surface.
 *
 * @param state The selected version's resolve state.
 */
export function useArtifactSandbox(state: ArtifactSourceState): ArtifactSandboxHandle {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [sticky, setSticky] = useState<SandboxSource | null>(null);
  const [epoch, setEpoch] = useState(0);
  const [doc, setDoc] = useState<ArtifactHarnessDocument | null>(null);
  const [log, setLog] = useState<ArtifactBridgeLog>(EMPTY_ARTIFACT_BRIDGE_LOG);

  // During a load the previous source stands in; a settled non-sandbox state
  // clears it, so an unavailable ref can never keep executing stale code.
  const current =
    state.status === "ok" ? sandboxSourceOf(state) : state.status === "loading" ? sticky : null;
  const oversized = current !== null && current.source.length > ARTIFACT_SRCDOC_MAX_CHARS;
  const kind = current?.kind ?? null;
  const source = current?.source ?? null;

  useEffect(() => {
    if (state.status === "ok") {
      const next = sandboxSourceOf(state);
      setSticky((previous) => (sameSandboxSource(previous, next) ? previous : next));
    } else if (state.status !== "loading") {
      setSticky((previous) => (previous === null ? previous : null));
    }
  }, [state]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `epoch` is not read in the body on purpose - it is the Reload re-trigger. Removing it would make Reload a no-op.
  useEffect(() => {
    if (kind === null || source === null || source.length > ARTIFACT_SRCDOC_MAX_CHARS) {
      setDoc(null);
      return;
    }
    // A new document is a new render: fresh token, fresh log. The iframe
    // element is not part of this state, so it is reused in place.
    setDoc(buildArtifactHarness({ kind, source, token: createArtifactBridgeToken() }));
    setLog(EMPTY_ARTIFACT_BRIDGE_LOG);
  }, [kind, source, epoch]);

  const token = doc?.token ?? null;
  useEffect(() => {
    if (token === null) return;
    const onMessage = (event: MessageEvent) => {
      const message = parseArtifactBridgeMessage(event, {
        // Read live: the iframe may have navigated (a new document) since the
        // listener was attached.
        sourceWindow: iframeRef.current?.contentWindow ?? null,
        token,
      });
      if (message === null) return;
      setLog((previous) => appendArtifactBridgeEntry(previous, message));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [token]);

  const reload = useCallback(() => setEpoch((value) => value + 1), []);
  const clearLog = useCallback(() => setLog(EMPTY_ARTIFACT_BRIDGE_LOG), []);

  return {
    iframeRef,
    srcdoc: doc?.srcdoc ?? null,
    kind,
    source,
    language: current?.language ?? "",
    active: current !== null,
    oversized,
    log,
    reload,
    clearLog,
  };
}
