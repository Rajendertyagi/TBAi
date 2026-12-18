/**
 * Smart address bar parsing and display for the Browser toolbar.
 *
 * Everything here is pure so the policy is testable without a DOM:
 *
 * - **Input** is lenient about what a user actually types (`localhost:5173`,
 *   `example.com`, `HTTPS://Example.com/Path`) but strict about the result:
 *   only an `http(s)` URL is ever returned. `file:`, `javascript:`, `data:`
 *   and `mailto:` are refused, matching the tab/store URL policy.
 * - **Display** splits a URL into the highlighted host and the dimmed path -
 *   the address bar shows where you are, not just a string.
 * - **Home** is the dev-server list: history entries whose host is local.
 */
import { normalizeBrowserUrl } from "../state/scopeRef";

/** A scheme with its `//` authority marker (`http://`, `file://`). */
const SCHEME_WITH_SLASHES = /^([a-z][a-z0-9+.-]*):\/\//i;

/** Any scheme prefix at all (`javascript:`, `mailto:`, `data:`). */
const ANY_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * `host:port` typed with no scheme. The colon is a PORT here, not a scheme -
 * `new URL("localhost:5173")` would otherwise parse `localhost:` as the
 * protocol and silently lose the port.
 */
const HOST_WITH_PORT = /^[^\s/:]+:\d+(?:[/?#]|$)/;

/**
 * Turn typed address text into a strict `http(s)` URL.
 *
 * A bare host gets `http://` (dev servers are plain HTTP); an explicit
 * uppercase scheme is accepted (`HTTPS://` normalizes through the URL parser);
 * a non-http scheme is rejected. `http://bad:port:extra` is unparseable and
 * therefore rejected too, never coerced.
 *
 * @returns The normalized URL, or null for blank/unparseable/disallowed input.
 */
export function normalizeAddressInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const candidate = SCHEME_WITH_SLASHES.test(trimmed)
    ? trimmed
    : HOST_WITH_PORT.test(trimmed)
      ? `http://${trimmed}`
      : ANY_SCHEME.test(trimmed)
        ? trimmed
        : `http://${trimmed}`;
  return normalizeBrowserUrl(candidate);
}

/** The two visually distinct halves of a displayed address. */
export interface AddressParts {
  /** Host (and port): the highlighted part. */
  host: string;
  /** Path, query and hash: the dimmed part (empty for a site root). */
  path: string;
}

/**
 * Split an http(s) URL for display. The trailing `/` of a site root is
 * dropped so `example.com` does not read `example.com/`.
 */
export function splitAddress(url: string): AddressParts | null {
  const normalized = normalizeBrowserUrl(url);
  if (!normalized) return null;
  const parsed = new URL(normalized);
  const path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  return { host: parsed.host, path: path === "/" ? "" : path };
}

/**
 * What the address input shows for a page: the URL, or "" for a blank tab.
 * A blank tab is address entry only - it must never display `about:blank`.
 */
export function displayAddress(url: string | null | undefined): string {
  if (!url) return "";
  if (url === "about:blank") return "";
  return normalizeBrowserUrl(url) ?? url;
}

/** Hosts that are a developer's own machine. */
const LOCAL_DEV_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "::1"]);

/**
 * Whether a URL points at a local dev server - the Home list's filter.
 * `*.localhost` counts (the RFC 6761 wildcard), as does the bare loopback.
 */
export function isLocalDevUrl(url: string): boolean {
  const normalized = normalizeBrowserUrl(url);
  if (!normalized) return false;
  const host = new URL(normalized).hostname.replace(/^\[|\]$/g, "");
  return LOCAL_DEV_HOSTS.has(host) || host.endsWith(".localhost");
}

/**
 * Move through an autocomplete list with wrap-around; -1 means "nothing
 * highlighted yet" and is entered from either end.
 */
export function moveSuggestionIndex(current: number, count: number, delta: 1 | -1): number {
  if (count <= 0) return -1;
  if (current < 0) return delta === 1 ? 0 : count - 1;
  return (current + delta + count) % count;
}

/** Whether two URLs name the same page (both normalized; blank never matches). */
export function isSamePage(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = normalizeBrowserUrl(a ?? "");
  const right = normalizeBrowserUrl(b ?? "");
  return left !== null && left === right;
}
