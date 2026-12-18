/**
 * Markdown rendering policy: Mermaid resource limits and image hosts.
 *
 * Owner: `web/src/config/` (shared configuration). Consumers:
 * `markdown-text.tsx` (rehype chain), `streamdownMermaid.tsx` (engine limits).
 * Rationale and decisions: `docs/2026-12-13-streamdown-audit-remediation-plan.md`.
 */

import { defaultRehypePlugins, type StreamdownProps } from "streamdown";

/**
 * Mermaid's own text cap, pinned as ours.
 *
 * Mermaid substitutes a placeholder diagram for text above `maxTextSize`
 * (default 50,000) instead of parsing it, so anything larger can never render
 * as a real diagram. We refuse before the engine and say so.
 */
export const MERMAID_MAX_CHARS = 50_000;

/** Mermaid's flowchart edge cap, pinned as ours (upstream default 500). */
export const MERMAID_MAX_EDGES = 500;

/**
 * GenUI source caps (checked BEFORE parsing).
 *
 * An oversized spec block is never parsed or rendered: it degrades to the raw
 * code view with Copy Spec. Sized generously for real generated interfaces
 * (the 36-component vocabulary produces a few KB) and tuned against real
 * specs later - these are the plan's starting values, not measured ones.
 */
export const GENUI_MAX_SOURCE_CHARS = 120_000;

/** Maximum elements one generated spec may carry. */
export const GENUI_MAX_ELEMENTS = 300;

/**
 * Maximum items one `repeat` may mount.
 *
 * The renderer does not virtualize repeats, so this bounds the mounted tree.
 * The fence shows "showing first N of M" and the Raw view keeps the source.
 */
export const GENUI_MAX_REPEAT_ITEMS = 50;

/**
 * Aggregate element-instance budget for repeated content in one spec.
 *
 * Each `repeat` mounts every item and repeats nest, so the per-array cap alone
 * is not a bound: 50 items x 50 items is 2,500 mounts. This is the global
 * ceiling across all repeats in a block. 500 rendered instances is already
 * beyond a readable chat block, so cutting there loses nothing a reader would
 * scroll through, and the Raw view keeps the full source.
 */
export const GENUI_MAX_RENDERED_NODES = 500;

/**
 * Longest code a `CodeSnippet` renders inline.
 *
 * The snippet is a short copyable fragment, not a file viewer: past this it is
 * truncated with a visible note (the fence budget still applies to the code
 * renderer, this bounds the generated payload).
 */
export const GENUI_MAX_SNIPPET_CHARS = 20_000;

/**
 * Largest file a generated `downloadFile` action may produce.
 *
 * The payload is model output carried in the message, so it is already bounded
 * by the source cap; this is the tighter, product-level limit for a download
 * (a quarter megabyte of text is a report, not a data dump).
 */
export const GENUI_MAX_DOWNLOAD_BYTES = 256 * 1024;

/**
 * How long a download blob URL stays alive after the click.
 *
 * Revoking on the next tick races the browser/WebView2 download handoff and
 * can cancel the save; a minute is far past any handoff and bounds the leak.
 */
export const GENUI_DOWNLOAD_REVOKE_DELAY_MS = 60_000;

/**
 * Chart bound: data points one generated chart may carry.
 *
 * Charts live in their own lazy sub-chunk, but the DATA is model output: a
 * 10,000-point series would still mount 10,000 SVG nodes. The cap is
 * enforced before the chart renders; the excess is cut with a visible note.
 * Charts are single-series by construction (the `series` prop is a display
 * name), so there is no series cap.
 */
export const GENUI_MAX_CHART_POINTS = 200;

/**
 * How many per-block GenUI state stores are kept.
 *
 * A virtualized remount restores form state from this bounded in-memory LRU;
 * it is UI state only, never persisted conversation content.
 */
export const GENUI_STATE_LRU_SIZE = 50;

/**
 * Largest serialized per-block draft kept in `sessionStorage`.
 *
 * A draft is model-form UI state the user typed; a quarter-megabyte cap would
 * let one block fill the whole session store. Above this the draft is dropped
 * with a visible note and the form keeps working.
 */
export const GENUI_MAX_DRAFT_BYTES = 32 * 1024;

/**
 * How long a stored draft stays restorable.
 *
 * `sessionStorage` already ends with the page session; this bounds a draft
 * that survives inside a long-lived window.
 */
export const GENUI_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Hosts allowed to serve markdown images.
 *
 * Empty by default: every remote image is denied. A model-authored image URL
 * is a passive beacon (the webview fetches it with no click), and this is a
 * local-first desktop app with no need for remote markdown images. Add a host
 * here only with a concrete need; attachments are not affected.
 */
export const MARKDOWN_IMAGE_HOSTS: readonly string[] = [];

/** Thrown when an image allowlist is configured without an origin to resolve it. */
export class MarkdownOriginRequiredError extends Error {
  constructor() {
    super("MARKDOWN_IMAGE_HOSTS is non-empty but no origin is available for rehype-harden");
    this.name = "MarkdownOriginRequiredError";
  }
}

/** Thrown when an image allowlist entry is not a bare host. */
export class MarkdownImageHostError extends Error {
  constructor(readonly host: string) {
    super(`MARKDOWN_IMAGE_HOSTS entry must be a bare host (no scheme, no path): "${host}"`);
    this.name = "MarkdownImageHostError";
  }
}

/**
 * Normalizes the configured image hosts.
 *
 * The ONE owner of this rule (the GenUI URL policy imports it too). Entries are
 * trimmed, lowercased (a URL's `host` is always lowercase) and empties dropped;
 * anything carrying a scheme or a path is rejected loudly - silently
 * reinterpreting "https://cdn.example/x" as a host would allow a different
 * origin than the one written.
 *
 * @param hosts The configured entries.
 * @returns Bare, lowercase host names, in order.
 * @throws {MarkdownImageHostError} for an entry with a scheme or path.
 */
export function normalizeImageHosts(hosts: readonly string[]): string[] {
  const normalized: string[] = [];
  for (const raw of hosts) {
    const host = raw.trim().toLowerCase();
    if (host === "") continue;
    if (/[:/\\]/.test(host)) throw new MarkdownImageHostError(raw);
    normalized.push(host);
  }
  return normalized;
}

/**
 * The rehype chain for chat markdown.
 *
 * Passing `rehypePlugins` REPLACES Streamdown's defaults, so every native step
 * is kept explicitly and only `harden`'s policy is narrowed:
 * - protocols: http/https/mailto (http is required so local dev-server links
 *   such as `http://localhost:5173` survive to the click router);
 * - no data images;
 * - images only from `hosts`, never the `"*"` default.
 *
 * `defaultOrigin` is added ONLY when `hosts` is non-empty - the only case
 * `rehype-harden` requires it - so importing this module in a DOM-less test
 * environment never needs `window`. A configured allowlist without an origin
 * is a real misconfiguration and fails loudly.
 *
 * @param hosts Image hosts to allow (empty denies every remote image).
 * @param origin The app origin, or null when no DOM exists.
 * @returns The rehype plugin list.
 * @throws {MarkdownOriginRequiredError} when `hosts` is non-empty and `origin` is null.
 */
export function buildRehypePlugins(
  hosts: readonly string[],
  origin: string | null,
): NonNullable<StreamdownProps["rehypePlugins"]> {
  const allowedImagePrefixes = normalizeImageHosts(hosts).map((host) => `https://${host}`);
  if (allowedImagePrefixes.length > 0 && origin === null) throw new MarkdownOriginRequiredError();
  // `defaultRehypePlugins` is typed as Record<string, Pluggable>, which erases
  // the `[plugin, options]` tuple of `harden`; read it back to override only
  // its options. `defaultOrigin` is destructured OUT so the key is truly
  // absent when there is nothing to resolve against (its native value is
  // `undefined`; an explicit `defaultOrigin: undefined` is equivalent, but the
  // absence is what the empty-allowlist contract states).
  const harden = defaultRehypePlugins.harden as [unknown, Record<string, unknown>];
  const { defaultOrigin: _nativeDefaultOrigin, ...hardenOptions } = harden[1];
  return [
    defaultRehypePlugins.raw,
    defaultRehypePlugins.sanitize,
    defaultRehypePlugins.undoubleClobberPrefix,
    [
      harden[0],
      {
        ...hardenOptions,
        allowDataImages: false,
        allowedProtocols: ["http", "https", "mailto"],
        allowedImagePrefixes,
        ...(origin !== null && allowedImagePrefixes.length > 0 ? { defaultOrigin: origin } : {}),
      },
    ],
  ] as NonNullable<StreamdownProps["rehypePlugins"]>;
}
