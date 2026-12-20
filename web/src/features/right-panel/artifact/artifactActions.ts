/**
 * Toolbar actions of the Artifact surface that reach outside it.
 *
 * Each one exists only where the capability is real:
 *
 * - Copy writes the EXACT resolved source (never the harness, never a
 *   re-serialized form).
 * - Download saves the exact source as a standalone file named by kind - the
 *   artifact as authored, not the sandbox wrapper (TSX/JSX download as
 *   `.tsx`/`.jsx`).
 * - Fullscreen asks the element it is given (the preview pane) for the
 *   Fullscreen API; a browser without it gets `false`, not a fake toggle.
 * - Open in window is the one place a choice was required. DECISION: a blob
 *   URL opened with `window.open`, not a popup we `document.write` into. The
 *   blob keeps the source out of the opener's DOM entirely, and the returned
 *   window has its `opener` severed. (A blob document inherits this page's
 *   origin, so severing the opener matters; the alternative - writing the
 *   artifact into a popup - would leave it same-origin AND scripted by us.)
 *   For TSX/JSX the document is the ASSEMBLED harness (import map, Tailwind,
 *   bootstrap), never the raw TSX: a blob window is a top-level page, so it
 *   loads the absolute preview-lib URLs and is not the parent's CSP-bound
 *   srcdoc. Tailwind-bearing HTML opens the same assembled srcdoc, because
 *   that is the document carrying the Tailwind runtime; plain HTML/SVG open
 *   their exact source. Without an assembled document a React artifact
 *   reports `false` (the caller disables it with a reason) - it never falls
 *   back to plain text. The URL lives for
 *   {@link ARTIFACT_EXTERNAL_URL_TTL_MS} so the new window can load it, then
 *   revokes itself.
 */

import type { ArtifactKind } from "../state/artifactSource";
import { isSandboxedArtifactKind, isTsxArtifactKind } from "./artifactHarness";
import { ARTIFACT_EXTERNAL_URL_TTL_MS } from "./limits";

/** Extension per kind for a downloaded standalone artifact. */
const DOWNLOAD_EXTENSION: Readonly<Record<ArtifactKind, string>> = {
  html: "html",
  svg: "svg",
  markdown: "md",
  json: "json",
  mermaid: "mmd",
  tsx: "tsx",
  jsx: "jsx",
  code: "txt",
};

/** MIME type per kind for the downloaded source. */
const SOURCE_MIME_TYPE: Readonly<Record<ArtifactKind, string>> = {
  html: "text/html;charset=utf-8",
  svg: "image/svg+xml;charset=utf-8",
  markdown: "text/markdown;charset=utf-8",
  json: "application/json;charset=utf-8",
  mermaid: "text/plain;charset=utf-8",
  tsx: "text/plain;charset=utf-8",
  jsx: "text/plain;charset=utf-8",
  code: "text/plain;charset=utf-8",
};

/** The assembled React harness is an HTML document, by construction. */
const HARNESS_MIME_TYPE = "text/html;charset=utf-8";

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
  const blob = new Blob([source], { type: SOURCE_MIME_TYPE[kind] });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = artifactDownloadFileName(kind);
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Open `documentText` as a blob window with a severed opener. */
function openBlobWindow(documentText: string, mimeType: string): boolean {
  const blob = new Blob([documentText], { type: mimeType });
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

/**
 * Open the artifact in a separate browser window through a blob URL.
 *
 * @param source The exact resolved source, opened as-is when no assembled
 *   document exists (HTML/SVG).
 * @param kind The artifact kind (decides what is standalone).
 * @param assembledDocument The assembled document to open INSTEAD of the raw
 *   source when one exists: the compiled harness for TSX/JSX, or the
 *   Tailwind-injected sandbox document for HTML that uses Tailwind utilities.
 * @returns False when the kind is not a standalone document, a React
 *   artifact has no compiled harness yet, or the window was blocked; the
 *   caller surfaces that instead of pretending it opened.
 */
export function openArtifactInExternalWindow(
  source: string,
  kind: ArtifactKind,
  assembledDocument?: string | null,
): boolean {
  if (isTsxArtifactKind(kind)) {
    // Never raw TSX text: a React artifact opens as its assembled document.
    return assembledDocument ? openBlobWindow(assembledDocument, HARNESS_MIME_TYPE) : false;
  }
  if (!isSandboxedArtifactKind(kind)) return false;
  return openBlobWindow(assembledDocument ?? source, SOURCE_MIME_TYPE[kind]);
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
