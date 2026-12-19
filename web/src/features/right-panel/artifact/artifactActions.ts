/**
 * Toolbar actions of the Artifact surface that reach outside it.
 *
 * Each one exists only where the capability is real:
 *
 * - Copy writes the EXACT resolved source (never the harness, never a
 *   re-serialized form).
 * - Download saves the exact source as a standalone file named by kind - the
 *   artifact as authored, not the sandbox wrapper.
 * - Fullscreen asks the element it is given (the preview pane) for the
 *   Fullscreen API; a browser without it gets `false`, not a fake toggle.
 * - Open in window is the one place a choice was required. DECISION: a blob
 *   URL opened with `window.open`, not a popup we `document.write` into. The
 *   blob keeps the source out of the opener's DOM entirely, and the returned
 *   window has its `opener` severed. (A blob document inherits this page's
 *   origin, so severing the opener matters; the alternative - writing the
 *   artifact into a popup - would leave it same-origin AND scripted by us.)
 *   The URL lives for {@link ARTIFACT_EXTERNAL_URL_TTL_MS} so the new window
 *   can load it, then revokes itself.
 */

import type { ArtifactKind } from "../state/artifactSource";
import { isSandboxedArtifactKind } from "./artifactHarness";
import { ARTIFACT_EXTERNAL_URL_TTL_MS } from "./limits";

/** Extension per kind for a downloaded standalone artifact. */
const DOWNLOAD_EXTENSION: Readonly<Record<ArtifactKind, string>> = {
  html: "html",
  svg: "svg",
  markdown: "md",
  json: "json",
  mermaid: "mmd",
  code: "txt",
};

/** MIME type per kind for Blob-backed download/open. */
const MIME_TYPE: Readonly<Record<ArtifactKind, string>> = {
  html: "text/html;charset=utf-8",
  svg: "image/svg+xml;charset=utf-8",
  markdown: "text/markdown;charset=utf-8",
  json: "application/json;charset=utf-8",
  mermaid: "text/plain;charset=utf-8",
  code: "text/plain;charset=utf-8",
};

/** Standalone file name for one artifact kind. */
export function artifactDownloadFileName(kind: ArtifactKind): string {
  return `artifact.${DOWNLOAD_EXTENSION[kind]}`;
}

/**
 * Save the exact source as a standalone file.
 *
 * The URL is revoked on the next task: revoking synchronously can cancel the
 * download in some engines before it starts.
 */
export function downloadArtifactSource(source: string, kind: ArtifactKind): void {
  const blob = new Blob([source], { type: MIME_TYPE[kind] });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = artifactDownloadFileName(kind);
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * Open the artifact in a separate browser window through a blob URL.
 *
 * @returns False when the kind is not a standalone document or the window was
 *   blocked; the caller surfaces that instead of pretending it opened.
 */
export function openArtifactInExternalWindow(source: string, kind: ArtifactKind): boolean {
  if (!isSandboxedArtifactKind(kind)) return false;
  const blob = new Blob([source], { type: MIME_TYPE[kind] });
  const url = URL.createObjectURL(blob);
  const opened = window.open(url, "_blank");
  if (opened === null) {
    URL.revokeObjectURL(url);
    return false;
  }
  opened.opener = null;
  const timer: ReturnType<typeof setTimeout> & { unref?: () => void } = setTimeout(
    () => URL.revokeObjectURL(url),
    ARTIFACT_EXTERNAL_URL_TTL_MS,
  );
  // Bun/Node timers can unref; a browser timer cannot. Never let a cleanup
  // timer keep a headless process (tests) alive for its full TTL.
  timer.unref?.();
  return true;
}

/** Put `element` into fullscreen; false when the API is absent or refused. */
export async function requestArtifactFullscreen(
  element: HTMLElement | null | undefined,
): Promise<boolean> {
  if (!element || typeof element.requestFullscreen !== "function") return false;
  try {
    await element.requestFullscreen();
    return true;
  } catch {
    return false;
  }
}
