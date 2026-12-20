/**
 * The preview-libs directory contract: where the pre-built browser modules
 * live, and what the static route may serve from there.
 *
 * ## Why this module exists
 *
 * The build (`scripts/build-preview-libs.ts`) writes the directory and the
 * route (`src/routes/workbench.ts`) reads it. If each kept its own copy of the
 * directory name, manifest name or size bound, a rename on one side would leave
 * the other serving nothing - and the failure would look like a missing build,
 * not like a drifted constant. Both import this module instead.
 *
 * ## Layout
 *
 * `dist/web/preview-libs/` sits inside the served SPA directory, so the
 * packaged app carries it automatically: Tauri bundles `../dist/web/*` and
 * `src/config/web-dist.ts` resolves `<dirname(execPath)>/web` when packaged.
 * The manifest is the only stable name; every module and chunk it lists is
 * content-hashed, which is what makes immutable caching safe.
 */
import path from "node:path";
import { WEB_DIST_DIR } from "./web-dist";

/** Directory name under the served web root. */
export const PREVIEW_LIBS_DIR_NAME = "preview-libs";

/**
 * Stable manifest name. It is the one file whose name does not change, so the
 * endpoint can find the allowlist, and it is served with revalidation rather
 * than immutable caching.
 */
export const PREVIEW_LIBS_MANIFEST_NAME = "manifest.json";

/** Full API prefix; the workbench sub-app mounts the same route as `/preview-libs/*`. */
export const PREVIEW_LIBS_ROUTE_PREFIX = "/api/workbench/preview-libs";

/** Absolute directory this install serves preview libraries from. */
export const PREVIEW_LIBS_DIR = path.join(WEB_DIST_DIR, PREVIEW_LIBS_DIR_NAME);

/**
 * Upper bound for one served preview-lib file (a module, chunk or the copied
 * Tailwind runtime). The real build is a few MB; this is a bound, not a target.
 */
export const PREVIEW_LIBS_MAX_FILE_BYTES = 8 * 1024 * 1024;

/** Upper bound for the manifest itself; it is a small JSON document. */
export const PREVIEW_LIBS_MAX_MANIFEST_BYTES = 256 * 1024;

/** Content-hashed names never change for a given URL. */
export const PREVIEW_LIBS_IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

/** The manifest's name is stable, so it must be revalidated. */
export const PREVIEW_LIBS_REVALIDATE_CACHE_CONTROL = "no-cache";

/**
 * The manifest written by the pre-build and read by the route.
 *
 * `files` is the complete allowlist (entries, shared chunks and copied
 * globals); `modules` and `globals` map import-map specifiers to the entry a
 * browser should import. Every value is a flat file name - never a path.
 */
export interface PreviewLibsManifest {
  readonly version: 1;
  readonly modules: Readonly<Record<string, string>>;
  readonly globals: Readonly<Record<string, string>>;
  readonly files: readonly string[];
}

/**
 * Whether a name is a flat, allowlistable preview-lib file name.
 *
 * The route joins this name onto the preview-libs directory, so it must be
 * impossible for it to name anything outside it: no separators (either
 * platform), no `..`, no URL syntax, no NUL, no leading dot. The manifest is
 * validated with the same predicate, so a corrupt or hostile manifest cannot
 * widen the allowlist either.
 *
 * @param name - A requested or manifest-listed file name.
 * @returns True when the name is a single plain file name.
 */
export function isSafePreviewLibFileName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && !name.includes("..");
}
