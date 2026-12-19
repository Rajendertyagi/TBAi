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
 *
 * Every multi-call operation holds the scope's command slot for its whole
 * sequence (`runExclusive`): an agent action spans list -> validate ->
 * execute, and `newTab` spans daemon probe -> list -> create -> list ->
 * startup-tab cleanup -> owner attribution, so concurrent callers in one
 * scope can neither interleave nor misattribute ownership.
 *
 * ## Ownership metadata (non-authoritative)
 *
 * The service records who OPENED a tab (`owner: "user" | "agent"`) per
 * `targetId`. It is a label for the UI - it never decides whether a tab exists,
 * and it is reconciled away by the next live listing when the tab is gone. A
 * tab that appeared outside this service (a popup, a raw CLI command) has no
 * recorded opener and is reported as `"user"`: the conservative label, since
 * an unknown tab is more likely the human's than the agent's.
 *
 * An agent action is resolved against one `targetId` and then re-checked
 * against the live active tab: if the active tab is no longer the resolved one
 * (the user switched tabs in between), the action is DROPPED - never retargeted
 * at whatever is active now. The re-list, the check and the CLI action are one
 * unit on the scope's command slot (`runExclusive`), so no other TBAi-issued
 * command for the scope can slip between them. Page-level staleness (a
 * navigation inside one tab) is the relay's generation contract, not this
 * service's.
 *
 * The target comes from the agent's own last resolved tab: an agent-owned open
 * records the tab it created, and a later action is checked against that
 * record. A read does NOT move the record - otherwise reading the user's tab
 * would retarget the next action at it. Only an agent-owned tab is ever
 * resolvable: closing a tab forgets it, and an explicit user takeover
 * (`takeControl`) marks the tab user-owned, forgets the agent's target, and
 * ABORTS an agent action already running for the scope, so the next agent
 * action is refused instead of hitting the user's tab and the current one
 * cannot outlive the takeover. An aborted action reports a typed
 * `{ status: "aborted" }` outcome; a caller cancellation still propagates.
 *
 * ## Cold starts
 *
 * Any command - including `tab list` - starts a cold daemon with its own
 * startup tab. Creating a tab therefore asks `session info` first (a pure
 * state read that never spawns), and when the daemon is proven cold the
 * startup tab is closed once the requested tab exists, never orphaned.
 *
 * ## Control commands
 *
 * Navigation, viewport, media, cookie clearing and page HTML are fixed typed
 * CLI commands in the same managed session as the tabs - never a raw
 * model-supplied command line. URL inputs pass the strict `http(s)`
 * `normalizeBrowserUrl`, so `file:`, `javascript:`, `data:` and `chrome:` can
 * never be loaded. A session's cookies are its own Chrome profile's, so
 * clearing them cannot touch another workspace scope.
 */
import { z } from "zod";
import type { WorkspaceRef } from "../../shared/workspaceRef";
import {
  BROWSER_STREAM_MAX_HEIGHT,
  BROWSER_STREAM_MAX_WIDTH,
  normalizeBrowserUrl,
  type BrowserExecuteOptions,
  type BrowserResult,
} from "../browser";
import { ToolError } from "../tools";
import { workspaceRefKey } from "../workbench/scopeResolver";
import {
  browserSessionManager,
  type BrowserSessionManager,
  type BrowserSlotRunner,
} from "./sessionManager";

/** The one listing invocation; `--json` carries the stable target ids. */
export const BROWSER_TAB_LIST_ARGS: readonly string[] = ["tab", "list", "--json"];

/**
 * The daemon-state probe. `session info` only reads state - it never starts a
 * daemon - which is what makes it safe to ask before any spawning command.
 */
export const BROWSER_SESSION_INFO_ARGS: readonly string[] = ["session", "info", "--json"];

/**
 * Viewport bounds the browser pane may request. The maxima ARE the streamed
 * frame ceilings (`BROWSER_STREAM_MAX_WIDTH`/`HEIGHT`), imported rather than
 * repeated: a viewport larger than the frame ceiling could never be shown.
 */
export const BROWSER_VIEWPORT_MIN_WIDTH = 320;
export const BROWSER_VIEWPORT_MAX_WIDTH = BROWSER_STREAM_MAX_WIDTH;
export const BROWSER_VIEWPORT_MIN_HEIGHT = 240;
export const BROWSER_VIEWPORT_MAX_HEIGHT = BROWSER_STREAM_MAX_HEIGHT;

/** Colour schemes the page can be emulated with. */
export type BrowserColorScheme = "light" | "dark";

/** Who opened a tab. A label only: it never decides whether the tab exists. */
export type BrowserTabOwner = "user" | "agent";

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

/** A live tab plus the recorded opener metadata. */
export interface BrowserTabRecord extends BrowserTab {
  owner: BrowserTabOwner;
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

/** `session info --json` envelope; only the daemon activity flag is read. */
const sessionInfoEnvelopeSchema = z.object({
  success: z.boolean(),
  data: z.object({ active: z.boolean().nullish() }).nullish(),
});

/**
 * A tab the daemon opened by itself and nothing has touched since: no URL, no
 * title, no label. On a proven cold start this is the startup tab; on a warm
 * daemon it is indistinguishable from a user's blank tab, which is why it is
 * only ever closed when the daemon was proven cold.
 */
function isUntouchedBlankTab(tab: BrowserTab): boolean {
  return (tab.url === "" || tab.url === "about:blank") && tab.title === "" && tab.label === null;
}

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

/** Stable failure codes of the browser control surface (REST maps them). */
export type BrowserTabErrorCode = "tab_not_found" | "invalid_url" | "command_failed";

/** Typed control failure: a subclass, so existing `ToolError` callers keep working. */
export class BrowserTabError extends ToolError {
  constructor(
    readonly code: BrowserTabErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "BrowserTabError";
  }
}

/** Outcome of closing one tab. */
export interface BrowserTabCloseResult {
  /** Tabs left after the close; empty when the session ended. */
  tabs: BrowserTabRecord[];
  /** True when the closed tab was the last one, so the session was closed. */
  sessionClosed: boolean;
}

/** Options a new tab accepts; all are optional (a blank tab is valid). */
export interface BrowserTabNewOptions {
  /** Navigation target; strict http(s) only. */
  url?: string;
  /** CLI label (`docs`, `app`) - an alternative selector, never identity. */
  label?: string;
  /** Who opened it; defaults to `"user"` (the UI boundary). */
  owner?: BrowserTabOwner;
}

/** A clamped viewport request, as applied. */
export interface BrowserViewport {
  width: number;
  height: number;
}

/** Bounded page HTML for Copy Page HTML/Code. */
export interface BrowserPageHtml {
  html: string;
  /** True when the CLI output exceeded the bound and was cut. */
  truncated: boolean;
  /** UTF-8 size of the returned HTML. */
  bytes: number;
}

/**
 * Resolved outcome of one agent action: executed, deliberately dropped, or
 * aborted by a user takeover. Every executed/aborted outcome carries a
 * {@link BrowserResult}, so callers can render it without branching on why the
 * action did not run.
 */
export type BrowserAgentActionOutcome =
  | { status: "ran"; targetId: string; result: BrowserResult }
  | { status: "dropped"; targetId: string; reason: "tab_changed" }
  | { status: "aborted"; targetId: string; result: BrowserResult };

export interface BrowserTabServiceOptions {
  /** Session owner; defaults to the process-wide manager. */
  manager?: BrowserSessionManager;
}

/**
 * Clamp a requested viewport into the streamed-frame bounds. Values outside
 * the range are clamped, not rejected: Fit and the presets can legitimately
 * compute an out-of-range size from a small or huge panel.
 */
export function clampBrowserViewport(width: number, height: number): BrowserViewport {
  return {
    width: Math.min(BROWSER_VIEWPORT_MAX_WIDTH, Math.max(BROWSER_VIEWPORT_MIN_WIDTH, width)),
    height: Math.min(BROWSER_VIEWPORT_MAX_HEIGHT, Math.max(BROWSER_VIEWPORT_MIN_HEIGHT, height)),
  };
}

/**
 * The typed result a takeover-aborted agent action reports: failed, with the
 * CLI's abort reason when it raised one and a stable fallback otherwise.
 */
function abortedActionResult(args: readonly string[], error: unknown): BrowserResult {
  return {
    action: args[0] ?? "unknown",
    ok: false,
    exitCode: null,
    stdout: "",
    stderr:
      error instanceof Error && error.message
        ? error.message
        : "browser action aborted: the user took control",
  };
}

/**
 * Typed tab and control operations over one scope's managed session. All
 * references cross this boundary as `targetId`; the ephemeral `t<N>` never
 * leaves.
 */
export class BrowserTabService {
  private readonly manager: BrowserSessionManager;
  /** Opener metadata per scope key, then target id. Never an existence source. */
  private readonly owners = new Map<string, Map<string, BrowserTabOwner>>();
  /** The tab each scope's agent last resolved; the target a later action is checked against. */
  private readonly agentTargets = new Map<string, string>();
  /**
   * Abort handles of agent actions per scope (running or queued; the command
   * slot serializes them). Takeover fires them; a set because parallel tool
   * calls can queue more than one.
   */
  private readonly agentAborts = new Map<string, Set<AbortController>>();

  constructor(options: BrowserTabServiceOptions = {}) {
    this.manager = options.manager ?? browserSessionManager;
  }

  /** Live tabs for a scope, freshly listed (this is the reconciliation). */
  async listTabs(ref: WorkspaceRef): Promise<BrowserTabRecord[]> {
    return this.reconcileOwners(ref, await this.listNative(ref));
  }

  /**
   * Open a tab and return the reconciled list, recording its opener.
   *
   * A cold scope is reconciled, not orphaned: the daemon's own startup tab
   * (spawned by the first command) is closed once the requested tab exists.
   * An agent-owned open also becomes the target a later agent action is
   * checked against.
   */
  async newTab(ref: WorkspaceRef, options: BrowserTabNewOptions = {}): Promise<BrowserTabRecord[]> {
    const args = ["tab", "new"];
    if (options.label) args.push("--label", options.label);
    if (options.url !== undefined) {
      const url = normalizeBrowserUrl(options.url);
      if (!url) throw new BrowserTabError("invalid_url", "tab new requires an http(s) url");
      args.push(url);
    }
    // The whole probe -> create -> cleanup -> attribution sequence is ONE unit
    // on the scope's command slot. Two concurrent opens used to interleave
    // their listings, so each diffed a list that already contained the other's
    // tab and mislabelled its owner (and its agent target).
    return this.manager.runExclusive(ref, async (run) => {
      // Ask the daemon state BEFORE any spawning command: `session info` never
      // starts one, so a `false` here proves the list below is the daemon's own
      // startup tab rather than something a user left open.
      const wasRunning = await this.daemonRunningWith(run);
      // The CLI does not report the new tab's stable id, so the opener is
      // attributed by diffing the live list - accurate because no other
      // command for this scope can run between the diff's two reads.
      const before = new Set((await this.listNativeWith(run)).map((tab) => tab.targetId));
      await this.runResultWith(run, args, "tab new");
      let tabs = await this.listNativeWith(run);
      const owners = this.ownersFor(ref);
      for (const tab of tabs) {
        if (!before.has(tab.targetId)) owners.set(tab.targetId, options.owner ?? "user");
      }
      if (wasRunning === false) {
        // Proven cold: the pre-create list was exactly the startup tab set.
        // Close the untouched blank ones now that the requested tab exists, so
        // `tab new` never leaves an orphan behind, then reconcile once more.
        for (const startup of tabs.filter((tab) => before.has(tab.targetId))) {
          if (!isUntouchedBlankTab(startup)) continue;
          await this.runResultWith(run, ["tab", "close", startup.tabId], "tab close");
        }
        tabs = await this.listNativeWith(run);
      }
      if (options.owner === "agent") {
        for (const tab of tabs) {
          if (!before.has(tab.targetId)) this.rememberAgentTarget(ref, tab.targetId);
        }
      }
      return this.reconcileOwners(ref, tabs);
    });
  }

  /**
   * Record the tab an agent operation resolved, so a later action runs against
   * that tab or not at all - never against whatever became active since.
   */
  rememberAgentTarget(ref: WorkspaceRef, targetId: string): void {
    this.agentTargets.set(workspaceRefKey(ref), targetId);
  }

  /** The recorded opener of one tab, or `"user"` when none was recorded. */
  ownerOf(ref: WorkspaceRef, targetId: string): BrowserTabOwner {
    return this.owners.get(workspaceRefKey(ref))?.get(targetId) ?? "user";
  }

  /**
   * The tab a follow-up agent action targets: the last tab an agent resolved,
   * or the active tab when nothing is remembered yet (recorded, so the next
   * action is checked against it). A user-owned tab is never returned: the
   * remembered target is forgotten and the action refused instead.
   *
   * Throws {@link BrowserTabError} when there is no agent-owned target.
   */
  async resolveAgentTarget(ref: WorkspaceRef): Promise<string> {
    const key = workspaceRefKey(ref);
    const remembered = this.agentTargets.get(key);
    if (remembered) {
      if (this.ownerOf(ref, remembered) === "agent") return remembered;
      // Handed back to the user (or gone): never act on it again.
      this.agentTargets.delete(key);
      throw new BrowserTabError("tab_not_found", "agent browser tab was taken over");
    }
    const active = (await this.listTabs(ref)).find((tab) => tab.active && tab.owner === "agent");
    if (!active) throw new BrowserTabError("tab_not_found", "no active agent browser tab");
    this.agentTargets.set(key, active.targetId);
    return active.targetId;
  }

  /** Select a tab by its stable id and return the reconciled list. */
  async selectTab(ref: WorkspaceRef, targetId: string): Promise<BrowserTabRecord[]> {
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
    if (!tab) throw new BrowserTabError("tab_not_found", "browser tab not found");
    const key = workspaceRefKey(ref);
    if (tabs.length <= 1) {
      await this.manager.closeSession(ref);
      this.owners.delete(key);
      this.agentTargets.delete(key);
      return { tabs: [], sessionClosed: true };
    }
    await this.runOrThrow(ref, ["tab", "close", tab.tabId], "tab close");
    this.owners.get(key)?.delete(targetId);
    this.forgetAgentTarget(targetId);
    return { tabs: await this.listTabs(ref), sessionClosed: false };
  }

  /**
   * Close the whole managed session for a scope (Close All Tabs), keeping the
   * persistent profile on disk. Returns whether a session was closed.
   */
  async closeAllTabs(ref: WorkspaceRef): Promise<boolean> {
    const closed = await this.manager.closeSession(ref);
    const key = workspaceRefKey(ref);
    this.owners.delete(key);
    this.agentTargets.delete(key);
    return closed;
  }

  /**
   * Hand a tab back to the user (the UI's Take control): abort the scope's
   * in-flight agent actions, record the tab as user-owned and forget every
   * agent target pointing at it, so the agent can never resolve it again.
   * The tab must be live - a stale id is refused.
   *
   * The abort happens BEFORE the slot is entered: a running action holds the
   * scope's command slot, so a takeover that queued first could never cancel
   * it. The metadata flip then runs in the same slot atomically with its live
   * check, so no agent action can slip between validation and ownership.
   */
  async takeControl(ref: WorkspaceRef, targetId: string): Promise<BrowserTabRecord[]> {
    this.yieldToHumanInput(ref);
    return this.manager.runExclusive(ref, async (run) => {
      const tabs = this.reconcileOwners(ref, await this.listNativeWith(run));
      if (!tabs.some((tab) => tab.targetId === targetId)) {
        throw new BrowserTabError("tab_not_found", "browser tab not found");
      }
      this.ownersFor(ref).set(targetId, "user");
      this.forgetAgentTarget(targetId);
      return this.reconcileOwners(ref, tabs);
    });
  }

  /**
   * Navigate to a strict http(s) URL and return the normalized target.
   * Anything else (`file:`, `javascript:`, `data:`, `chrome:`) is refused
   * before a command is built.
   */
  async navigate(ref: WorkspaceRef, rawUrl: string): Promise<string> {
    const url = normalizeBrowserUrl(rawUrl);
    if (!url) throw new BrowserTabError("invalid_url", "navigation requires an http(s) url");
    await this.runOrThrow(ref, ["open", url], "navigate");
    return url;
  }

  /** History back in the active tab. */
  async back(ref: WorkspaceRef): Promise<void> {
    await this.runOrThrow(ref, ["back"], "back");
  }

  /** History forward in the active tab. */
  async forward(ref: WorkspaceRef): Promise<void> {
    await this.runOrThrow(ref, ["forward"], "forward");
  }

  /**
   * Reload the active tab. The pinned CLI has no cache-bypassing reload flag,
   * so a hard reload re-navigates to the current URL (a fresh document,
   * back/forward cache bypassed); when the URL cannot be read it falls back to
   * a plain reload.
   */
  async reload(ref: WorkspaceRef, options: { hard?: boolean } = {}): Promise<void> {
    if (options.hard) {
      const current = await this.manager.runCommand(ref, ["get", "url"]);
      const url = current.exitCode === 0 ? normalizeBrowserUrl(current.stdout.trim()) : null;
      await this.runOrThrow(ref, url ? ["open", url] : ["reload"], "reload");
      return;
    }
    await this.runOrThrow(ref, ["reload"], "reload");
  }

  /** Set the page viewport, clamped to the streamed-frame bounds. */
  async setViewport(ref: WorkspaceRef, width: number, height: number): Promise<BrowserViewport> {
    const viewport = clampBrowserViewport(width, height);
    await this.runOrThrow(
      ref,
      ["set", "viewport", String(viewport.width), String(viewport.height)],
      "viewport",
    );
    return viewport;
  }

  /** Emulate a light or dark colour scheme for the active page. */
  async setMedia(ref: WorkspaceRef, colorScheme: BrowserColorScheme): Promise<BrowserColorScheme> {
    await this.runOrThrow(ref, ["set", "media", colorScheme], "media");
    return colorScheme;
  }

  /**
   * Clear cookies for this scope only. The managed session has its own Chrome
   * profile per scope, so no other workspace's cookies can be reached.
   */
  async clearCookies(ref: WorkspaceRef): Promise<void> {
    await this.runOrThrow(ref, ["cookies", "clear"], "cookies clear");
  }

  /**
   * Read the active page's HTML, bounded to the CLI output ceiling.
   *
   * Deliberately without native content-boundary markers: this payload is for
   * the user's clipboard (Copy Page HTML/Code), not model context, and markers
   * would corrupt the copied document.
   */
  async pageHtml(ref: WorkspaceRef): Promise<BrowserPageHtml> {
    const result = await this.runResult(ref, ["get", "html", "html"], "html");
    return {
      // The result shaper already applied the cap and redaction: its flag is
      // the only truthful truncation signal, because text cut to exactly the
      // cap is indistinguishable from text that was exactly the cap.
      html: result.stdout,
      truncated: result.truncated ?? false,
      bytes: Buffer.byteLength(result.stdout, "utf8"),
    };
  }

  /**
   * Run one agent action against the tab it was resolved for.
   *
   * Re-lists first: a missing target is a typed refusal, and a target that is
   * not provably the ACTIVE tab is dropped (the user switched away), never
   * retargeted at the new active tab. An unreadable active tab drops too - the
   * action cannot be proven to hit the tab it resolved.
   *
   * The re-list, the check and the CLI action hold the scope's command slot as
   * one unit, so a tab switch issued by another CLI command cannot interleave
   * after validation. A takeover aborts the action through its per-scope
   * controller; that abort resolves as `{ status: "aborted" }`. An abort from
   * the caller's own signal still propagates as cancellation.
   */
  async runAgentAction(
    ref: WorkspaceRef,
    targetId: string,
    args: string[],
    options: BrowserExecuteOptions = {},
  ): Promise<BrowserAgentActionOutcome> {
    const key = workspaceRefKey(ref);
    const controller = new AbortController();
    const callerSignal = options.abortSignal ?? options.signal;
    // Takeover aborts through the controller; the caller's cancellation keeps
    // reaching the CLI unchanged through the combined signal.
    const signal = callerSignal
      ? AbortSignal.any([callerSignal, controller.signal])
      : controller.signal;
    this.trackAgentAbort(key, controller);
    try {
      return await this.manager.runExclusive(ref, async (run) => {
        const tabs = this.reconcileOwners(ref, await this.listNativeWith(run));
        const target = tabs.find((tab) => tab.targetId === targetId);
        if (!target) throw new BrowserTabError("tab_not_found", "browser tab not found");
        const active = tabs.find((tab) => tab.active);
        if (!active || active.targetId !== targetId) {
          return { status: "dropped", targetId, reason: "tab_changed" };
        }
        try {
          const result = await this.runResultWith(run, args, "agent action", {
            abortSignal: signal,
          });
          return { status: "ran", targetId, result };
        } catch (error) {
          // Only a takeover abort becomes an outcome; anything else (including
          // the caller cancelling) stays the error the CLI path raised.
          if (!controller.signal.aborted) throw error;
          return { status: "aborted", targetId, result: abortedActionResult(args, error) };
        }
      });
    } finally {
      this.untrackAgentAbort(key, controller);
    }
  }

  /** One fresh list, then the entry for `targetId` or a typed refusal. */
  private async requireTab(ref: WorkspaceRef, targetId: string): Promise<BrowserTabRecord> {
    const tabs = await this.listTabs(ref);
    const tab = tabs.find((entry) => entry.targetId === targetId);
    if (!tab) throw new BrowserTabError("tab_not_found", "browser tab not found");
    return tab;
  }

  /**
   * Whether the scope's daemon is already running, asked WITHOUT starting it
   * (`session info` only reads state). `null` means the answer was unreadable:
   * the caller then keeps the previous behavior instead of guessing. Runs
   * through the already-held slot runner, never re-entering the queue.
   */
  private async daemonRunningWith(run: BrowserSlotRunner): Promise<boolean | null> {
    const result = await run([...BROWSER_SESSION_INFO_ARGS]);
    if (result.exitCode !== 0) return null;
    try {
      const parsed = sessionInfoEnvelopeSchema.safeParse(JSON.parse(result.stdout));
      if (!parsed.success || !parsed.data.success) return null;
      return parsed.data.data?.active ?? null;
    } catch {
      return null;
    }
  }

  /** Raw live tabs from the CLI; the only authoritative source. */
  private async listNative(ref: WorkspaceRef): Promise<BrowserTab[]> {
    return this.parseListResult(await this.manager.runCommand(ref, [...BROWSER_TAB_LIST_ARGS]));
  }

  /** The same listing through an unlocked slot runner (already inside the slot). */
  private async listNativeWith(run: BrowserSlotRunner): Promise<BrowserTab[]> {
    return this.parseListResult(await run([...BROWSER_TAB_LIST_ARGS]));
  }

  /** One listing result -> typed tabs; unreadable never becomes "zero tabs". */
  private parseListResult(result: BrowserResult): BrowserTab[] {
    if (result.exitCode !== 0) {
      throw new BrowserTabError(
        "command_failed",
        `browser tab list failed with exit ${result.exitCode ?? "?"}`,
      );
    }
    try {
      return parseTabList(result.stdout);
    } catch (error) {
      throw new BrowserTabError(
        "command_failed",
        error instanceof Error ? error.message : "browser tab list failed",
      );
    }
  }

  /** Forget every remembered agent target pointing at a closed/released tab. */
  private forgetAgentTarget(targetId: string): void {
    for (const [key, target] of [...this.agentTargets]) {
      if (target === targetId) this.agentTargets.delete(key);
    }
  }

  /** Register one agent action's abort handle so a takeover can cancel it. */
  private trackAgentAbort(key: string, controller: AbortController): void {
    let controllers = this.agentAborts.get(key);
    if (!controllers) {
      controllers = new Set();
      this.agentAborts.set(key, controllers);
    }
    controllers.add(controller);
  }

  /** Drop a settled action's handle; the scope entry goes with the last one. */
  private untrackAgentAbort(key: string, controller: AbortController): void {
    const controllers = this.agentAborts.get(key);
    if (!controllers) return;
    controllers.delete(controller);
    if (controllers.size === 0) this.agentAborts.delete(key);
  }

  /**
   * Hand a scope back to the human: abort every agent action in it, running or
   * queued. Used by Take control and by active canvas input (mouse press,
   * release or wheel; key events) arriving on the relay. An aborted action
   * reports a typed `aborted` outcome and releases the scope's command slot
   * when it settles, so takeover never waits on the action it cancelled.
   */
  yieldToHumanInput(ref: WorkspaceRef): void {
    const controllers = this.agentAborts.get(workspaceRefKey(ref));
    if (!controllers) return;
    for (const controller of [...controllers]) controller.abort();
  }

  /** Attach recorded owners to a live list, pruning entries for gone tabs. */
  private reconcileOwners(ref: WorkspaceRef, tabs: BrowserTab[]): BrowserTabRecord[] {
    const owners = this.owners.get(workspaceRefKey(ref));
    if (!owners) return tabs.map((tab) => ({ ...tab, owner: "user" }));
    const live = new Set(tabs.map((tab) => tab.targetId));
    for (const targetId of [...owners.keys()]) {
      if (!live.has(targetId)) owners.delete(targetId);
    }
    return tabs.map((tab) => ({ ...tab, owner: owners.get(tab.targetId) ?? "user" }));
  }

  /** The owner map for a scope, created on first use. */
  private ownersFor(ref: WorkspaceRef): Map<string, BrowserTabOwner> {
    const key = workspaceRefKey(ref);
    let owners = this.owners.get(key);
    if (!owners) {
      owners = new Map();
      this.owners.set(key, owners);
    }
    return owners;
  }

  /** Run one command and return its raw result, refusing on a non-zero exit. */
  private async runResult(
    ref: WorkspaceRef,
    args: string[],
    operation: string,
    options: BrowserExecuteOptions = {},
  ): Promise<BrowserResult> {
    return this.runResultWith(
      (a, o) => this.manager.runCommand(ref, a, o),
      args,
      operation,
      options,
    );
  }

  /** The same refusal through an unlocked slot runner (already inside the slot). */
  private async runResultWith(
    run: BrowserSlotRunner,
    args: string[],
    operation: string,
    options: BrowserExecuteOptions = {},
  ): Promise<BrowserResult> {
    const result = await run(args, options);
    if (result.exitCode !== 0) {
      const reason = result.stderr.trim().slice(0, 500);
      throw new BrowserTabError(
        "command_failed",
        `browser ${operation} failed with exit ${result.exitCode ?? "?"}${reason ? `: ${reason}` : ""}`,
      );
    }
    return result;
  }

  /** Run a typed command and discard its payload. */
  private async runOrThrow(ref: WorkspaceRef, args: string[], operation: string): Promise<void> {
    await this.runResult(ref, args, operation);
  }
}

/** The process-wide tab service over the shared session manager. */
export const browserTabService = new BrowserTabService();
