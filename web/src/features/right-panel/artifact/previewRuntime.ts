/**
 * The React artifact runtime, parent side: preview-libs manifest and transpile.
 *
 * The sandboxed iframe cannot call the transpile endpoint itself (it is an
 * ordinary `/api/*` route with the global origin policy, and its origin is
 * opaque), so the PARENT compiles and hands the result to the harness. This
 * module owns that exchange:
 *
 * - `GET /api/workbench/preview-libs/manifest.json` is fetched ONCE and cached
 *   for the app lifetime; the manifest is the import map and the globals
 *   allowlist. A failed fetch is not cached - the next artifact may retry.
 * - `POST /api/workbench/artifacts/transpile` compiles one complete source.
 *   The caller's `AbortSignal` is forwarded to `fetch`, so a version switch,
 *   reload or unmount cancels the request; the backend honors the same signal
 *   (an aborted compile answers 409 and is never cached) without superseding
 *   any other request.
 *
 * Failures are structured (`ArtifactCompileError`), never a thrown string: the
 * drawer renders them and Fix with AI quotes them. `network` is the
 * frontend-only kind for "the compiler/preview libs could not be reached" - the
 * backend's own kinds are `syntax`, `unsupported-import` and `size`.
 */

import { apiFetch, ensureApiBaseUrl } from "../../../lib/platform";
import { logger } from "../../../lib/logger";
import { rightPanelConfig } from "../config";

const copy = rightPanelConfig.copy;

/** Read-only preview-lib endpoint (the backend mounts the same path). */
export const PREVIEW_LIBS_PATH = "/api/workbench/preview-libs";

/** Stable manifest name inside the preview-libs directory. */
export const PREVIEW_LIBS_MANIFEST_PATH = `${PREVIEW_LIBS_PATH}/manifest.json`;

/** The TSX/JSX compile endpoint. */
export const ARTIFACT_TRANSPILE_PATH = "/api/workbench/artifacts/transpile";

/**
 * The preview-libs manifest as this feature consumes it.
 *
 * Declared here rather than imported from the backend config: the web bundle
 * must not reach into `src/`, and only these three fields cross the wire.
 */
export interface PreviewLibsManifest {
  readonly version: 1;
  readonly modules: Readonly<Record<string, string>>;
  readonly globals: Readonly<Record<string, string>>;
  readonly files: readonly string[];
}

/** One transpiled artifact module: browser ESM plus its export names. */
export interface ArtifactTranspiledModule {
  readonly code: string;
  readonly exports: readonly string[];
}

/** Why an artifact could not be previewed. */
export type ArtifactCompileErrorKind = "syntax" | "unsupported-import" | "size" | "network";

/** Structured failure the drawer renders and Fix with AI quotes. */
export interface ArtifactCompileError {
  readonly kind: ArtifactCompileErrorKind;
  readonly message: string;
  /** 1-based source position, when the compiler reported one. */
  readonly line?: number;
  readonly column?: number;
  /** The offending import specifier for `unsupported-import`. */
  readonly specifier?: string;
}

/** One compile request's outcome. `aborted` means the caller moved on. */
export type ArtifactTranspileOutcome =
  | { readonly status: "ok"; readonly module: ArtifactTranspiledModule }
  | { readonly status: "error"; readonly error: ArtifactCompileError }
  | { readonly status: "aborted" };

/** A complete compile: the module plus what the harness needs to assemble it. */
export type ArtifactCompileOutcome =
  | {
      readonly status: "ok";
      readonly module: ArtifactTranspiledModule;
      readonly manifest: PreviewLibsManifest;
      readonly apiBaseUrl: string;
    }
  | { readonly status: "error"; readonly error: ArtifactCompileError }
  | { readonly status: "aborted" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}

/**
 * Validate a manifest payload.
 *
 * A wrong shape is treated like a missing build: the import map cannot be
 * trusted from a half-valid document.
 */
export function parsePreviewLibsManifest(value: unknown): PreviewLibsManifest | null {
  if (!isRecord(value) || value.version !== 1) return null;
  if (!isStringRecord(value.modules)) return null;
  const globals = value.globals === undefined ? {} : value.globals;
  if (!isStringRecord(globals)) return null;
  if (!Array.isArray(value.files) || !value.files.every((file) => typeof file === "string")) {
    return null;
  }
  return { version: 1, modules: value.modules, globals, files: value.files };
}

/** The successful transpile body, or null when it is not the contract. */
export function parseTranspiledModule(value: unknown): ArtifactTranspiledModule | null {
  if (!isRecord(value) || typeof value.code !== "string" || value.code === "") return null;
  const exports = Array.isArray(value.exports)
    ? value.exports.filter((name): name is string => typeof name === "string")
    : [];
  return { code: value.code, exports };
}

const BACKEND_ERROR_KINDS: ReadonlySet<string> = new Set(["syntax", "unsupported-import", "size"]);

/** A structured compile error body, or null when it is not one. */
export function parseArtifactCompileError(value: unknown): ArtifactCompileError | null {
  if (!isRecord(value) || typeof value.message !== "string") return null;
  const kind = typeof value.kind === "string" ? value.kind : null;
  if (kind === null || !BACKEND_ERROR_KINDS.has(kind)) return null;
  return {
    kind: kind as ArtifactCompileError["kind"],
    message: value.message,
    ...(typeof value.line === "number" ? { line: value.line } : {}),
    ...(typeof value.column === "number" ? { column: value.column } : {}),
    ...(typeof value.specifier === "string" ? { specifier: value.specifier } : {}),
  };
}

/** The one-line error text the drawer shows and Fix with AI embeds. */
export function describeArtifactCompileError(error: ArtifactCompileError): string {
  const location =
    error.line === undefined
      ? ""
      : ` (line ${error.line}${error.column === undefined ? "" : `, column ${error.column}`})`;
  const specifier = error.specifier === undefined ? "" : ` [${error.specifier}]`;
  return `${error.kind}: ${error.message}${location}${specifier}`;
}

function networkError(message: string): ArtifactCompileError {
  return { kind: "network", message };
}

/* ── the manifest (fetched once) ────────────────────────────────────────── */

let manifestPromise: Promise<PreviewLibsManifest | null> | null = null;

async function fetchPreviewLibsManifest(): Promise<PreviewLibsManifest | null> {
  const response = await apiFetch(PREVIEW_LIBS_MANIFEST_PATH);
  if (!response.ok) {
    logger.warn("right-panel", "artifact_preview_manifest_failed", { status: response.status });
    return null;
  }
  const payload: unknown = await response.json().catch(() => null);
  const manifest = parsePreviewLibsManifest(payload);
  if (manifest === null) logger.warn("right-panel", "artifact_preview_manifest_invalid");
  return manifest;
}

/**
 * The preview-libs manifest, fetched at most once per successful load.
 *
 * Concurrent callers share one request. Failures are not cached (a retry is
 * allowed), which is why the promise is dropped when the answer is null.
 */
export function loadPreviewLibsManifest(): Promise<PreviewLibsManifest | null> {
  if (manifestPromise === null) {
    manifestPromise = fetchPreviewLibsManifest()
      .catch(() => null)
      .then((manifest) => {
        if (manifest === null) manifestPromise = null;
        return manifest;
      });
  }
  return manifestPromise;
}

/** Test-only reset: the cache is module state with no persistence. */
export function resetPreviewLibsManifestForTests(): void {
  manifestPromise = null;
}

/* ── the absolute preview origin ────────────────────────────────────────── */

/**
 * The backend origin, absolute and without a trailing slash.
 *
 * The import map needs an origin even in browser mode, where `getApiBaseUrl()`
 * is "" and the page itself is served by the backend - so the page origin is
 * the answer there. In desktop mode the verified backend URL is used, because
 * the page origin is Tauri's custom scheme, not the API.
 */
export async function previewApiBaseUrl(): Promise<string> {
  const base = await ensureApiBaseUrl();
  const resolved = base !== "" ? base : typeof window === "undefined" ? "" : window.location.origin;
  return resolved.replace(/\/+$/, "");
}

/* ── the transpile request ─────────────────────────────────────────────── */

/**
 * Compile one complete TSX/JSX source through the backend.
 *
 * Never throws: an abort, a structured compile error and an unreachable
 * compiler are all named outcomes.
 */
export async function transpileArtifact(input: {
  code: string;
  language: "tsx" | "jsx";
  signal: AbortSignal;
}): Promise<ArtifactTranspileOutcome> {
  let response: Response;
  try {
    response = await apiFetch(ARTIFACT_TRANSPILE_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: input.code, language: input.language }),
      signal: input.signal,
    });
  } catch {
    return input.signal.aborted
      ? { status: "aborted" }
      : { status: "error", error: networkError(copy.artifactCompileRequestFailed) };
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    // The backend's answer for an aborted request: this compile was discarded.
    if (response.status === 409) return { status: "aborted" };
    return {
      status: "error",
      error:
        parseArtifactCompileError(payload) ?? networkError(copy.artifactCompileInvalidResponse),
    };
  }
  const module = parseTranspiledModule(payload);
  if (module === null) {
    return { status: "error", error: networkError(copy.artifactCompileInvalidResponse) };
  }
  return { status: "ok", module };
}

/**
 * Everything one React preview needs: the manifest, the absolute origin and
 * the compiled module. Aborted (never stale) when `signal` fires mid-flight.
 */
export async function compileTsxArtifact(
  language: "tsx" | "jsx",
  code: string,
  signal: AbortSignal,
): Promise<ArtifactCompileOutcome> {
  const manifest = await loadPreviewLibsManifest();
  if (signal.aborted) return { status: "aborted" };
  if (manifest === null) {
    return { status: "error", error: networkError(copy.artifactPreviewLibsUnavailable) };
  }
  let apiBaseUrl: string;
  try {
    apiBaseUrl = await previewApiBaseUrl();
  } catch {
    return { status: "error", error: networkError(copy.artifactPreviewLibsUnavailable) };
  }
  if (apiBaseUrl === "") {
    return { status: "error", error: networkError(copy.artifactPreviewLibsUnavailable) };
  }
  const transpiled = await transpileArtifact({ code, language, signal });
  if (transpiled.status !== "ok") return transpiled;
  return { status: "ok", module: transpiled.module, manifest, apiBaseUrl };
}
