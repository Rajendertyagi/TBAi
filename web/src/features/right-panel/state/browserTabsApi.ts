import type { WorkspaceRef } from "@shared/workspaceRef";
import { logger } from "../../../lib/logger";
import { apiFetch } from "../../../lib/platform";
import { closeAllBrowserTabs } from "../browser/browserControlApi";
import { isBrowserTabLive, type BrowserTabRecord, type NativeBrowserTab } from "./rightPanelStore";
import { normalizeBrowserUrl, workspaceRefKey } from "./scopeRef";

/**
 * Close one native Browser tab through `POST /api/workbench/browser/tabs/close`.
 *
 * The backend ends the managed session when the last tab closes, so the daemon
 * shuts down (the Chrome profile stays on disk for the next open) exactly when
 * the UI closes its last tab. `targetId` is the stable CDP id the tab record
 * mirrored - never the ephemeral `t<N>` selector.
 *
 * Failure is logged and reported, never thrown: the local tab is already gone,
 * and the next live tab-list sync is authoritative about what still exists.
 *
 * @returns true when the backend accepted the close.
 */
export async function closeBrowserTabOnServer(
  scope: WorkspaceRef,
  targetId: string,
): Promise<boolean> {
  try {
    const response = await apiFetch("/api/workbench/browser/tabs/close", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ref: scope, targetId }),
    });
    if (!response.ok) {
      logger.warn("app", "browser_tab_close_failed", { status: response.status });
      return false;
    }
    return true;
  } catch (error) {
    logger.warn("app", "browser_tab_close_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/** One native tab as the list route reports it; malformed entries are dropped. */
function parseNativeTabs(value: unknown): NativeBrowserTab[] {
  if (typeof value !== "object" || value === null) return [];
  const raw = (value as { tabs?: unknown }).tabs;
  if (!Array.isArray(raw)) return [];
  const tabs: NativeBrowserTab[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.targetId !== "string" || record.targetId === "") continue;
    tabs.push({
      targetId: record.targetId,
      ...(typeof record.url === "string" ? { url: record.url } : {}),
      ...(typeof record.title === "string" ? { title: record.title } : {}),
      ...(record.active === true ? { active: true } : {}),
      ...(record.owner === "user" || record.owner === "agent" ? { owner: record.owner } : {}),
    });
  }
  return tabs;
}

/**
 * Read this scope's live native tab list (`GET /tabs?scopeKey=`).
 *
 * @returns The live tabs, or null when the request failed - callers must not
 *   read a failure as "no tabs".
 */
export async function listBrowserTabsOnServer(
  scope: WorkspaceRef,
): Promise<NativeBrowserTab[] | null> {
  try {
    const scopeKey = encodeURIComponent(workspaceRefKey(scope));
    const response = await apiFetch(`/api/workbench/browser/tabs?scopeKey=${scopeKey}`);
    if (!response.ok) {
      logger.warn("app", "browser_tabs_list_failed", { status: response.status });
      return null;
    }
    return parseNativeTabs(await response.json());
  } catch (error) {
    logger.warn("app", "browser_tabs_list_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * Close one Browser tab record on the server.
 *
 * - A record with native identity closes exactly that target id.
 * - A live URL-only record (opened before the relay's native list synced) has
 *   no target id of its own: its native tab is resolved from the live list by
 *   normalized URL and closed precisely.
 * - When no native tab matches and this was the scope's LAST Browser tab, the
 *   scope-level close ends the session that record keeps alive (the daemon is
 *   invisible and restarts on the next open; the profile stays).
 * - A blank tab never had a session, so nothing is closed.
 *
 * @returns true when some backend close was accepted.
 */
export async function closeBrowserTabRecordOnServer(
  scope: WorkspaceRef,
  tab: BrowserTabRecord,
  isLastBrowserTab: boolean,
): Promise<boolean> {
  if (tab.agentBrowserTabRef) return closeBrowserTabOnServer(scope, tab.agentBrowserTabRef);
  if (!isBrowserTabLive(tab)) return false;
  const url = normalizeBrowserUrl(tab.url);
  const nativeTabs = await listBrowserTabsOnServer(scope);
  const match = url
    ? nativeTabs?.find((native) => normalizeBrowserUrl(native.url ?? "") === url)
    : undefined;
  if (match) return closeBrowserTabOnServer(scope, match.targetId);
  if (isLastBrowserTab) return closeAllBrowserTabs(scope);
  return false;
}
