/**
 * Native Agent Browser tabs, keyed by the stable CDP `targetId`.
 *
 * `t<N>` ids are per-daemon counters: a daemon restart renumbers them, so they
 * are NEVER stored. Every operation re-lists the live tabs and maps the
 * canonical `targetId` to whatever `t<N>` the current daemon reports -
 * reconciliation is a fresh read, not a migration pass. `tab list --json` is
 * the only authoritative tab source; there is no parallel local tab list.
 *
 * A failed or unreadable listing is an ERROR, never an empty list: "no tabs"
 * must not be indistinguishable from "could not ask". The same rule makes a
 * missing `targetId` a typed refusal instead of a guess at another tab.
 */
import { z } from "zod";
import type { WorkspaceRef } from "../../shared/workspaceRef";
import { normalizeBrowserUrl } from "../browser";
import { ToolError } from "../tools";
import { browserSessionManager, type BrowserSessionManager } from "./sessionManager";

/** The one listing invocation; `--json` carries the stable target ids. */
export const BROWSER_TAB_LIST_ARGS: readonly string[] = ["tab", "list", "--json"];

/** One live tab as the CLI reports it. */
export interface BrowserTab {
  /** Stable CDP target id: the canonical identity callers store. */
  targetId: string;
  /** Ephemeral per-daemon selector (`t<N>`); never store it across commands. */
  tabId: string;
  label: string | null;
  title: string;
  url: string;
  active: boolean;
  /** Background-throttling setting, when the CLI reports one. */
  keep: string | null;
  /** Page kind (`page`, ...), when the CLI reports one. */
  type: string | null;
}

/** `tab list --json` envelope; unknown fields are ignored. */
const tabListEnvelopeSchema = z.object({
  success: z.boolean(),
  data: z
    .object({
      tabs: z.array(
        z.object({
          active: z.boolean(),
          keep: z.string().nullish(),
          label: z.string().nullish(),
          tabId: z.string().min(1),
          targetId: z.string().min(1),
          title: z.string().nullish(),
          type: z.string().nullish(),
          url: z.string().nullish(),
        }),
      ),
    })
    .nullish(),
});

/**
 * Parse a `tab list --json` payload into the typed list.
 *
 * Throws {@link ToolError} when the payload is not JSON, reports failure, or
 * carries no tab array - an unreadable answer never becomes "zero tabs".
 */
export function parseTabList(stdout: string): BrowserTab[] {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    throw new ToolError("browser tab list returned unreadable output");
  }
  const parsed = tabListEnvelopeSchema.safeParse(json);
  if (!parsed.success || !parsed.data.success) {
    throw new ToolError("browser tab list failed");
  }
  const tabs = parsed.data.data?.tabs;
  if (!tabs) throw new ToolError("browser tab list returned no tab data");
  return tabs.map((tab) => ({
    targetId: tab.targetId,
    tabId: tab.tabId,
    label: tab.label ?? null,
    title: tab.title ?? "",
    url: tab.url ?? "",
    active: tab.active,
    keep: tab.keep ?? null,
    type: tab.type ?? null,
  }));
}

/** Outcome of closing one tab. */
export interface BrowserTabCloseResult {
  /** Tabs left after the close; empty when the session ended. */
  tabs: BrowserTab[];
  /** True when the closed tab was the last one, so the session was closed. */
  sessionClosed: boolean;
}

/** Options a new tab accepts; both are optional (a blank tab is valid). */
export interface BrowserTabNewOptions {
  /** Navigation target; strict http(s) only. */
  url?: string;
  /** CLI label (`docs`, `app`) - an alternative selector, never identity. */
  label?: string;
}

export interface BrowserTabServiceOptions {
  /** Session owner; defaults to the process-wide manager. */
  manager?: BrowserSessionManager;
}

/**
 * Typed tab operations over one scope's managed session. All references
 * cross this boundary as `targetId`; the ephemeral `t<N>` never leaves.
 */
export class BrowserTabService {
  private readonly manager: BrowserSessionManager;

  constructor(options: BrowserTabServiceOptions = {}) {
    this.manager = options.manager ?? browserSessionManager;
  }

  /** Live tabs for a scope, freshly listed (this is the reconciliation). */
  async listTabs(ref: WorkspaceRef): Promise<BrowserTab[]> {
    const result = await this.manager.runCommand(ref, [...BROWSER_TAB_LIST_ARGS]);
    if (result.exitCode !== 0) {
      throw new ToolError(`browser tab list failed with exit ${result.exitCode ?? "?"}`);
    }
    return parseTabList(result.stdout);
  }

  /** Open a tab and return the reconciled list. */
  async newTab(ref: WorkspaceRef, options: BrowserTabNewOptions = {}): Promise<BrowserTab[]> {
    const args = ["tab", "new"];
    if (options.label) args.push("--label", options.label);
    if (options.url !== undefined) {
      const url = normalizeBrowserUrl(options.url);
      if (!url) throw new ToolError("tab new requires an http(s) url");
      args.push(url);
    }
    await this.runOrThrow(ref, args, "tab new");
    return this.listTabs(ref);
  }

  /** Select a tab by its stable id and return the reconciled list. */
  async selectTab(ref: WorkspaceRef, targetId: string): Promise<BrowserTab[]> {
    const tab = await this.requireTab(ref, targetId);
    await this.runOrThrow(ref, ["tab", tab.tabId], "tab select");
    return this.listTabs(ref);
  }

  /**
   * Close a tab by its stable id. The last tab is ended by closing the managed
   * session instead: the CLI refuses to close a browser's final tab, so `tab
   * close` is never attempted for it (the profile stays on disk for the next
   * open).
   */
  async closeTab(ref: WorkspaceRef, targetId: string): Promise<BrowserTabCloseResult> {
    const tabs = await this.listTabs(ref);
    const tab = tabs.find((entry) => entry.targetId === targetId);
    if (!tab) throw new ToolError("browser tab not found");
    if (tabs.length <= 1) {
      await this.manager.closeSession(ref);
      return { tabs: [], sessionClosed: true };
    }
    await this.runOrThrow(ref, ["tab", "close", tab.tabId], "tab close");
    return { tabs: await this.listTabs(ref), sessionClosed: false };
  }

  /** One fresh list, then the entry for `targetId` or a typed refusal. */
  private async requireTab(ref: WorkspaceRef, targetId: string): Promise<BrowserTab> {
    const tabs = await this.listTabs(ref);
    const tab = tabs.find((entry) => entry.targetId === targetId);
    if (!tab) throw new ToolError("browser tab not found");
    return tab;
  }

  /** Run a tab command and refuse on a non-zero exit, keeping the CLI's reason. */
  private async runOrThrow(ref: WorkspaceRef, args: string[], operation: string): Promise<void> {
    const result = await this.manager.runCommand(ref, args);
    if (result.exitCode !== 0) {
      const reason = result.stderr.trim().slice(0, 500);
      throw new ToolError(
        `browser ${operation} failed with exit ${result.exitCode ?? "?"}${reason ? `: ${reason}` : ""}`,
      );
    }
  }
}

/** The process-wide tab service over the shared session manager. */
export const browserTabService = new BrowserTabService();
