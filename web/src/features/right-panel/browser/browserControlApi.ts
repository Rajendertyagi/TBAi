/**
 * Typed client for the scoped Browser control routes
 * (`/api/workbench/browser/*`).
 *
 * Every request carries only a `WorkspaceRef` (or its stable scope key) - the
 * backend resolves the session, clamps the viewport and enforces the URL
 * policy. These helpers never throw: a failed control is logged with a stable
 * action name and resolves null/false, so the toolbar degrades to its last
 * known state instead of crashing the pane. Nothing here ever handles a
 * session name, upstream port or host path.
 */
import type { WorkspaceRef } from "@shared/workspaceRef";
import { logger } from "../../../lib/logger";
import { apiFetch } from "../../../lib/platform";
import type { NativeBrowserTab } from "../state/rightPanelStore";
import type { BrowserViewportSize } from "./viewportFit";

/** Colour scheme emulated for the page. */
export type BrowserMediaScheme = "light" | "dark";

/** Bounded page HTML for the copy action. */
export interface BrowserPageHtml {
  html: string;
  truncated: boolean;
  bytes: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface PostOptions {
  signal?: AbortSignal;
}

/**
 * POST one JSON body and parse the answer with `parse`.
 * @returns The parsed payload, or null on transport/HTTP/shape failure.
 */
async function postJson<T>(
  action: string,
  path: string,
  body: unknown,
  parse: (value: unknown) => T | null,
  options: PostOptions = {},
): Promise<T | null> {
  try {
    const response = await apiFetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (!response.ok) {
      logger.warn("right-panel", "browser_control_failed", {
        action,
        status: response.status,
      });
      return null;
    }
    return parse(await response.json());
  } catch (error: unknown) {
    // An aborted request is a user action (Stop), not a failure worth a warn.
    if (error instanceof Error && error.name === "AbortError") return null;
    logger.warn("right-panel", "browser_control_failed", {
      action,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** Navigate the active tab; resolves the normalized URL on success. */
export async function navigateBrowser(
  scope: WorkspaceRef,
  url: string,
  options: PostOptions = {},
): Promise<string | null> {
  return postJson(
    "navigate",
    "/api/workbench/browser/navigate",
    { ref: scope, url },
    (value) => {
      if (!isRecord(value) || value.ok !== true || typeof value.url !== "string") return null;
      return value.url;
    },
    options,
  );
}

/** History back in the active tab. */
export async function goBackBrowser(
  scope: WorkspaceRef,
  options: PostOptions = {},
): Promise<boolean> {
  return (
    (await postJson(
      "back",
      "/api/workbench/browser/back",
      { ref: scope },
      (value) => (isRecord(value) && value.ok === true ? true : null),
      options,
    )) === true
  );
}

/** History forward in the active tab. */
export async function goForwardBrowser(
  scope: WorkspaceRef,
  options: PostOptions = {},
): Promise<boolean> {
  return (
    (await postJson(
      "forward",
      "/api/workbench/browser/forward",
      { ref: scope },
      (value) => (isRecord(value) && value.ok === true ? true : null),
      options,
    )) === true
  );
}

/** Reload the active tab; `hard` bypasses the cache by re-navigating. */
export async function reloadBrowser(
  scope: WorkspaceRef,
  hard: boolean,
  options: PostOptions = {},
): Promise<boolean> {
  return (
    (await postJson(
      hard ? "hard_reload" : "reload",
      "/api/workbench/browser/reload",
      { ref: scope, hard },
      (value) => (isRecord(value) && value.ok === true ? true : null),
      options,
    )) === true
  );
}

/** Set the page viewport; resolves the backend-clamped size. */
export async function setBrowserViewport(
  scope: WorkspaceRef,
  size: BrowserViewportSize,
  options: PostOptions = {},
): Promise<BrowserViewportSize | null> {
  return postJson(
    "viewport",
    "/api/workbench/browser/viewport",
    { ref: scope, width: size.width, height: size.height },
    (value) => {
      if (!isRecord(value)) return null;
      const width = value.width;
      const height = value.height;
      if (typeof width !== "number" || typeof height !== "number") return null;
      return { width, height };
    },
    options,
  );
}

/** Emulate a light/dark colour scheme for the page. */
export async function setBrowserMedia(
  scope: WorkspaceRef,
  colorScheme: BrowserMediaScheme,
  options: PostOptions = {},
): Promise<BrowserMediaScheme | null> {
  return postJson(
    "media",
    "/api/workbench/browser/media",
    { ref: scope, colorScheme },
    (value) => {
      if (!isRecord(value)) return null;
      return value.colorScheme === "light" || value.colorScheme === "dark"
        ? value.colorScheme
        : null;
    },
    options,
  );
}

/** Clear this scope's cookies only (its own Chrome profile). */
export async function clearBrowserCookies(scope: WorkspaceRef): Promise<boolean> {
  return (
    (await postJson(
      "cookies_clear",
      "/api/workbench/browser/cookies/clear",
      { ref: scope },
      (value) => (isRecord(value) && value.cleared === true ? true : null),
    )) === true
  );
}

/** Read the active page's bounded HTML for the copy action. */
export async function readBrowserPageHtml(scope: WorkspaceRef): Promise<BrowserPageHtml | null> {
  return postJson("html", "/api/workbench/browser/html", { ref: scope }, (value) => {
    if (!isRecord(value) || typeof value.html !== "string") return null;
    return {
      html: value.html,
      truncated: value.truncated === true,
      bytes: typeof value.bytes === "number" ? value.bytes : value.html.length,
    };
  });
}

/**
 * Parse a tab-route answer (`{ tabs: [...] }`) into the store's structural tab
 * shape. Only `targetId` is required - it is the stable identity - and
 * malformed entries are dropped, never coerced.
 *
 * @returns The tabs, or null when the envelope itself is unreadable.
 */
function parseNativeTabs(value: unknown): NativeBrowserTab[] | null {
  if (!isRecord(value) || !Array.isArray(value.tabs)) return null;
  const tabs: NativeBrowserTab[] = [];
  for (const item of value.tabs) {
    if (!isRecord(item) || typeof item.targetId !== "string" || item.targetId === "") continue;
    tabs.push({
      targetId: item.targetId,
      ...(typeof item.url === "string" ? { url: item.url } : {}),
      ...(typeof item.title === "string" ? { title: item.title } : {}),
      ...(item.active === true ? { active: true } : {}),
      ...(item.owner === "user" || item.owner === "agent" ? { owner: item.owner } : {}),
    });
  }
  return tabs;
}

/**
 * Open a NEW native tab at `url` (the backend enforces strict http(s)) and
 * resolve the live tab list it reconciled.
 *
 * @returns The live tabs, or null when the request failed - callers must not
 *   read a failure as "no tabs".
 */
export async function createBrowserTab(
  scope: WorkspaceRef,
  url: string,
  options: PostOptions = {},
): Promise<NativeBrowserTab[] | null> {
  return postJson(
    "tabs_new",
    "/api/workbench/browser/tabs",
    { ref: scope, url },
    parseNativeTabs,
    options,
  );
}

/**
 * Switch the active native tab to `targetId` - the stable CDP id, never the
 * ephemeral `t<N>` selector. The live `tabs` message that follows is the
 * authoritative UI source; this call only moves the backend selection.
 *
 * @returns true when the backend accepted the selection.
 */
export async function selectBrowserTab(
  scope: WorkspaceRef,
  targetId: string,
  options: PostOptions = {},
): Promise<boolean> {
  return (
    (await postJson(
      "tabs_select",
      "/api/workbench/browser/tabs/select",
      { ref: scope, targetId },
      (value) => (parseNativeTabs(value) !== null ? true : null),
      options,
    )) === true
  );
}

/** Close every tab of this scope's session (the profile stays on disk). */
export async function closeAllBrowserTabs(scope: WorkspaceRef): Promise<boolean> {
  return (
    (await postJson(
      "close_all",
      "/api/workbench/browser/tabs/close-all",
      { ref: scope },
      (value) => (isRecord(value) && typeof value.closed === "boolean" ? true : null),
    )) === true
  );
}

/**
 * Take a tab back from the agent: the backend marks it user-owned and forgets
 * the agent's target, so the agent can no longer act on it.
 *
 * @returns true when the backend accepted the takeover.
 */
export async function takeControlBrowserTab(
  scope: WorkspaceRef,
  targetId: string,
  options: PostOptions = {},
): Promise<boolean> {
  return (
    (await postJson(
      "take_control",
      "/api/workbench/browser/take-control",
      { ref: scope, targetId },
      (value) => (isRecord(value) && value.ok === true ? true : null),
      options,
    )) === true
  );
}
