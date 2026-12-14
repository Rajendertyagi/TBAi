/**
 * URL/origin policy for generated UI.
 *
 * Owner: `web/src/features/genui/`. The json-render library's own URL handling
 * allows `http:` and relative paths; TBAi's desktop rules do not. Every
 * URL-bearing registry entry (Image, Avatar, Link) goes through here, and the
 * link CLICK handler uses the same normalized target - one source of truth, so
 * the guard and the handler cannot disagree about what is openable.
 */

export type GenUiUrlKind = "image" | "link";

/**
 * The normalized URL a GenUI link may open, or null when it must not.
 *
 * Used by BOTH the render guard and the click handler: `new URL()` is what
 * normalizes `HTTPS://EXAMPLE.COM`, surrounding whitespace and `https:host`,
 * so a handler that string-prefixes instead would silently ignore valid links.
 *
 * @param raw The model-authored href.
 * @returns The normalized URL to open, or null.
 */
export function genUiLinkOpenTarget(raw: string): string | null {
  if (raw.trim() === "") return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  // Credentials in a model-authored URL are never legitimate.
  if (url.username !== "" || url.password !== "") return null;
  if (url.protocol === "https:" || url.protocol === "mailto:") return url.href;
  return null;
}

/**
 * Whether a generated URL may be rendered.
 *
 * - links: exactly what {@link genUiLinkOpenTarget} accepts;
 * - images: any absolute `https:` URL (maintainer decision 2026-12-14 -
 *   ordinary web images must render). Relative/local paths, `http:`, `data:`,
 *   `blob:` and URLs carrying credentials stay blocked. The beacon risk is
 *   ACCEPTED: the upstream Image forwards no img attributes, so no
 *   `referrerPolicy` can be applied at that layer.
 *
 * @param raw The model-authored URL.
 * @param kind What it will be used for.
 * @returns True when it may be used.
 */
export function isAllowedGenUiUrl(raw: string, kind: GenUiUrlKind): boolean {
  if (kind === "link") return genUiLinkOpenTarget(raw) !== null;
  if (raw.trim() === "") return false;
  let url: URL;
  try {
    // Absolute URLs only: a relative path inherits an origin we did not choose.
    url = new URL(raw.trim());
  } catch {
    return false;
  }
  if (url.username !== "" || url.password !== "") return false;
  return url.protocol === "https:";
}
