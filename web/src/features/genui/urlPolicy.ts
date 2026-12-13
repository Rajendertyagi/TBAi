/**
 * URL/origin policy for generated UI.
 *
 * Owner: `web/src/features/genui/`. The json-render library's own URL handling
 * allows `http:` and relative paths; TBAi's desktop rules do not. Every
 * URL-bearing registry entry (Image, Avatar, Link) goes through here.
 */

import { MARKDOWN_IMAGE_HOSTS } from "@/config/markdown";

export type GenUiUrlKind = "image" | "link";

/**
 * Whether a generated URL may be rendered or followed.
 *
 * - links: `https:` or `mailto:` only (the D6 posture);
 * - images: `https:` from a host in the allowlist only - remote by default
 *   denied, and relative/local paths are blocked too (no origin is trusted for
 *   images).
 *
 * @param raw The model-authored URL.
 * @param kind What it will be used for.
 * @param imageHosts Allowed image hosts (injectable for tests; defaults to config).
 * @returns True when it may be used.
 */
export function isAllowedGenUiUrl(
  raw: string,
  kind: GenUiUrlKind,
  imageHosts: readonly string[] = MARKDOWN_IMAGE_HOSTS,
): boolean {
  if (raw.trim() === "") return false;
  let url: URL;
  try {
    // Absolute URLs only: a relative path inherits an origin we did not choose.
    url = new URL(raw);
  } catch {
    return false;
  }
  if (kind === "link") return url.protocol === "https:" || url.protocol === "mailto:";
  return url.protocol === "https:" && imageHosts.includes(url.host);
}
