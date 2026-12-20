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
 * - A STREAMING fence is treated exactly like a load, never as a source: its
 *   body is a prefix that changes while it arrives, so it is not compiled and
 *   does not replace the mounted document. Only the FINAL fence triggers a
 *   compile or a harness swap.
 * - TSX/JSX is ASYNC: the source is compiled by the backend first
 *   (`previewRuntime.ts`), and the previous document stays mounted while it
 *   compiles. The in-flight compile is aborted on version switch, Reload and
 *   unmount; an aborted answer never touches state. A structured compile
 *   failure is kept for the drawer and cleared on the next switch/reload.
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
  isTsxArtifactKind,
  tailwindBearingHtml,
  type ArtifactHarnessDocument,
  type SandboxedArtifactKind,
} from "./artifactHarness";
import { ARTIFACT_SRCDOC_MAX_CHARS } from "./limits";
import {
  compileTsxArtifact,
  loadPreviewLibsManifest,
  previewApiBaseUrl,
  type ArtifactCompileError,
} from "./previewRuntime";
import type { ArtifactSourceState } from "./useArtifactSource";

/** The last resolved source the sandbox rendered, kept across a load. */
interface SandboxSource {
  kind: SandboxedArtifactKind;
  source: string;
  language: string;
}

/** A compile failure plus the attempt that produced it (stable identity). */
interface CompileErrorState {
  error: ArtifactCompileError;
  attempt: number;
}

export interface ArtifactSandboxHandle {
  /** Attach to the iframe; the bridge reads its live `contentWindow`. */
  iframeRef: RefObject<HTMLIFrameElement | null>;
  /** The document currently assigned to the iframe, or null. */
  srcdoc: string | null;
  /** The sandboxed kind (sticky across a load), or null. */
  kind: SandboxedArtifactKind | null;
  /** The source in the sandbox (sticky across a load), or null. */
  source: string | null;
  /** Fence language of `source` (for Code view beside it). */
  language: string;
  /** Whether a sandboxable artifact is selected: the iframe host renders. */
  active: boolean;
  /** The source exceeds the srcDoc budget: the note renders, no iframe. */
  oversized: boolean;
  /** TSX/JSX: a compile is in flight; the previous document stays mounted. */
  compiling: boolean;
  /** TSX/JSX: the latest structured compile failure, or null. */
  compileError: ArtifactCompileError | null;
  /** Stable identity of `compileError`, for Fix with AI's sent-once guard. */
  compileErrorKey: string | null;
  log: ArtifactBridgeLog;
  /** Rebuild the harness with a fresh token (the Reload action). */
  reload: () => void;
  /** Drop the captured console/error entries. */
  clearLog: () => void;
}

/** The resolved source when it is sandboxable AND final, else null. */
function sandboxSourceOf(state: ArtifactSourceState): SandboxSource | null {
  // A streaming fence body is a prefix, not a source: compiling or mounting it
  // would run half an artifact and swap the document on every token.
  if (state.status !== "ok" || state.streaming) return null;
  if (!isSandboxedArtifactKind(state.kind)) return null;
  return { kind: state.kind, source: state.source, language: state.language };
}

/**
 * Whether the previously mounted document stands in for the selected source:
 * a load (kind not known yet), or a streaming fence of a sandboxable kind.
 * A streaming non-sandbox source already has its final identity and keeps its
 * own preview, so it is not settling.
 */
function isSettling(state: ArtifactSourceState): boolean {
  if (state.status === "loading") return true;
  if (state.status !== "ok" || !state.streaming) return false;
  return isSandboxedArtifactKind(state.kind);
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
  const [compiling, setCompiling] = useState(false);
  const [compileError, setCompileError] = useState<CompileErrorState | null>(null);
  const compileAttempt = useRef(0);

  // During a load or a streaming fence the previous source stands in; a
  // settled non-sandbox state clears it, so an unavailable ref can never keep
  // executing stale code.
  const current = isSettling(state) ? sticky : sandboxSourceOf(state);
  const oversized = current !== null && current.source.length > ARTIFACT_SRCDOC_MAX_CHARS;
  const kind = current?.kind ?? null;
  const source = current?.source ?? null;

  useEffect(() => {
    // Streaming: the fence is not final yet - keep the mounted document and
    // wait, exactly as during a load.
    if (isSettling(state)) return;
    const next = sandboxSourceOf(state);
    setSticky((previous) => (sameSandboxSource(previous, next) ? previous : next));
  }, [state]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `epoch` is not read in the body on purpose - it is the Reload re-trigger. Removing it would make Reload a no-op.
  useEffect(() => {
    // A new version (or a Reload) starts a new attempt: an error from the
    // previous one is stale the moment this effect runs.
    setCompileError(null);
    if (kind === null || source === null || source.length > ARTIFACT_SRCDOC_MAX_CHARS) {
      setDoc(null);
      setCompiling(false);
      return;
    }
    const token = createArtifactBridgeToken();

    if (isTsxArtifactKind(kind)) {
      const controller = new AbortController();
      setCompiling(true);
      void compileTsxArtifact(kind, source, controller.signal).then((outcome) => {
        // The caller moved on: an aborted answer is never rendered.
        if (controller.signal.aborted || outcome.status === "aborted") return;
        setCompiling(false);
        if (outcome.status === "error") {
          compileAttempt.current += 1;
          setCompileError({ error: outcome.error, attempt: compileAttempt.current });
          return;
        }
        setDoc(
          buildArtifactHarness({
            kind,
            source,
            token,
            compiled: outcome.module,
            manifest: outcome.manifest,
            apiBaseUrl: outcome.apiBaseUrl,
          }),
        );
        setLog(EMPTY_ARTIFACT_BRIDGE_LOG);
      });
      return () => controller.abort();
    }

    setCompiling(false);
    if (kind === "html" && tailwindBearingHtml(source)) {
      // The Tailwind runtime is only known after the manifest loads; the
      // document is built once (never executed twice) when it does.
      let cancelled = false;
      void Promise.all([loadPreviewLibsManifest(), previewApiBaseUrl().catch(() => "")]).then(
        ([manifest, apiBaseUrl]) => {
          if (cancelled) return;
          setDoc(buildArtifactHarness({ kind, source, token, manifest, apiBaseUrl }));
          setLog(EMPTY_ARTIFACT_BRIDGE_LOG);
        },
      );
      return () => {
        cancelled = true;
      };
    }
    setDoc(buildArtifactHarness({ kind, source, token }));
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
    compiling,
    compileError: compileError?.error ?? null,
    compileErrorKey: compileError === null ? null : `compile:${compileError.attempt}`,
    log,
    reload,
    clearLog,
  };
}
