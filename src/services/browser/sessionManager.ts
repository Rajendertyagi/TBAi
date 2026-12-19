/**
 * Managed Agent Browser sessions, one per workspace scope.
 *
 * A scope is a `WorkspaceRef` (`project:<folderId>` or
 * `conversation:<id>`), so two chats in one registered project share a browser
 * session and every simple chat is isolated. Each scope gets:
 *
 * - a stable session NAME derived from a cryptographic hash of the scope key -
 *   Agent Browser accepts only Unicode letters/numbers, hyphens and
 *   underscores, and an absolute path must never appear in a session name;
 * - its own persistent Chrome PROFILE directory under
 *   `DATA_DIR/browser-profiles/<hash>` - sessions must never share a profile,
 *   or Chrome's `DevToolsActivePort` file collides and one daemon steals the
 *   other's tabs.
 *
 * Daemon hygiene is policy owned here, not by the CLI:
 * - at most {@link BROWSER_MAX_DAEMONS} live sessions; opening a fifth closes
 *   the least recently used IDLE one (the profile stays, so logins survive).
 *   A busy session is never an eviction victim: when every session has a
 *   command in flight the open is refused with a typed `capacity` error;
 * - an idle reaper closes a session after {@link BROWSER_IDLE_TIMEOUT_MS}
 *   without activity, and any user or agent browser command counts as
 *   activity (`activity()` is the bump, `runCommand()` applies it);
 * - {@link BrowserSessionManager.shutdownAll} latches teardown, so a late URL
 *   open cannot spawn a new daemon while the process is exiting.
 *
 * ## Command serialization and close safety
 *
 * Commands for ONE scope run one at a time through a per-scope promise tail
 * (`runCommand`), so an AI tool call and the relay's stream/status commands
 * can never interleave inside one daemon; different scopes stay independent.
 * Each running command is bounded by {@link BROWSER_TIMEOUT_MS}; a queued
 * command waits at most for the commands ahead of it. Cancellation is
 * threaded to the CLI unchanged: a command whose signal aborted before its
 * turn starts is refused by the runner (already-aborted check) and the tail
 * still advances, so one cancelled call never wedges a scope.
 *
 * A close never tears down a busy session: a last-tab close requested while a
 * command runs is deferred and the last finisher closes it, and LRU eviction
 * only considers idle entries.
 *
 * ## Human input arbitration
 *
 * Human pointer/keyboard/touch input reaches the daemon over the relay
 * WebSocket, not through this manager. Arbitration against agent commands is
 * wired in `relay.ts`: active human interaction (a mouse press/release/wheel
 * or a key event, never a passive pointer move) first aborts the scope's
 * running/queued agent actions through `BrowserTabService.yieldToHumanInput`,
 * then forwards upstream. An agent action that aborted releases the scope's
 * command slot when it settles, so a takeover never waits on the action it
 * cancelled.
 *
 * This module is lifecycle only: it creates the session entry and profile,
 * runs typed CLI commands inside it, and closes it. Tab ownership, the relay
 * and URL policy belong to later modules.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../../config/data-dir";
import { logger, normalizeError } from "../../lib/logger";
import type { WorkspaceRef } from "../../shared/workspaceRef";
import {
  BROWSER_IDLE_TIMEOUT_MS,
  BROWSER_MAX_OUTPUT_BYTES,
  BROWSER_TIMEOUT_MS,
  browserResultFromCommand,
  browserSessionEnv,
  defaultBrowserCommandRunner,
  type BrowserCommandRunner,
  type BrowserExecuteOptions,
  type BrowserResult,
} from "../browser";
import { resolveWorkspaceScopeRef, workspaceRefKey } from "../workbench/scopeResolver";

/** At most this many browser daemons stay live; the LRU one is closed first. */
export const BROWSER_MAX_DAEMONS = 4;

/** How often the idle reaper checks managed sessions. */
export const BROWSER_REAP_INTERVAL_MS = 60_000;

/** Ceiling for one lifecycle command (`close`): a hung CLI cannot block shutdown. */
export const BROWSER_CLOSE_TIMEOUT_MS = 15_000;

/** Subdirectory of `DATA_DIR` holding one Chrome profile per scope. */
export const BROWSER_PROFILES_DIRNAME = "browser-profiles";

/** TBAi-owned CLI config file name inside the profiles root. */
export const BROWSER_RUNTIME_CONFIG_FILENAME = "agent-browser.json";

/** Prefix of a managed session name; the rest is the scope hash. */
export const BROWSER_SESSION_PREFIX = "tbai";

/**
 * Values TBAi pins for every managed daemon. `AGENT_BROWSER_CONFIG` points at
 * the file holding these, and an explicit config replaces default discovery -
 * a project's `./agent-browser.json` can therefore never override them.
 *
 * `idleTimeout` is a STRING because the CLI parses it as a duration
 * (`1200000` is raw milliseconds); an integer is rejected as an invalid config.
 */
export const BROWSER_RUNTIME_CONFIG = {
  headed: false,
  idleTimeout: String(BROWSER_IDLE_TIMEOUT_MS),
  maxOutput: BROWSER_MAX_OUTPUT_BYTES,
} as const;

/** Root of the per-scope profiles (also holds the runtime config file). */
export function browserProfilesRoot(dataDir: string = DATA_DIR): string {
  return path.join(dataDir, BROWSER_PROFILES_DIRNAME);
}

/** The TBAi-owned CLI config file every managed spawn points at. */
export function browserRuntimeConfigPath(dataDir: string = DATA_DIR): string {
  return path.join(browserProfilesRoot(dataDir), BROWSER_RUNTIME_CONFIG_FILENAME);
}

/**
 * Stable 128-bit digest of a scope key, hex only - therefore always a valid
 * Agent Browser session label fragment. Identity, never a path.
 */
export function browserScopeHash(ref: WorkspaceRef): string {
  return createHash("sha256").update(workspaceRefKey(ref)).digest("hex").slice(0, 32);
}

/** Stable, CLI-valid session name for a scope. */
export function browserSessionName(ref: WorkspaceRef): string {
  return `${BROWSER_SESSION_PREFIX}_${browserScopeHash(ref)}`;
}

/** Unique persistent Chrome profile directory for a scope. */
export function browserProfileDir(ref: WorkspaceRef, dataDir: string = DATA_DIR): string {
  return path.join(browserProfilesRoot(dataDir), browserScopeHash(ref));
}

/**
 * Ensure the TBAi-owned runtime config exists with the pinned values and
 * return its path. Rewrites only when the content differs, so a project file
 * can never linger as the effective config.
 */
export function ensureBrowserRuntimeConfig(dataDir: string = DATA_DIR): string {
  const file = browserRuntimeConfigPath(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const desired = `${JSON.stringify(BROWSER_RUNTIME_CONFIG, null, 2)}\n`;
  let current: string | null = null;
  try {
    current = fs.readFileSync(file, "utf8");
  } catch {
    current = null; // first run
  }
  if (current !== desired) fs.writeFileSync(file, desired);
  return file;
}

/** Why a managed session was closed; used for structured logging only. */
export type BrowserCloseReason = "last_tab" | "idle" | "lru" | "shutdown";

/** Typed refusal: teardown in progress, or every daemon slot is busy. */
export type BrowserSessionErrorCode = "shutting_down" | "capacity";

export class BrowserSessionManagerError extends Error {
  constructor(
    readonly code: BrowserSessionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "BrowserSessionManagerError";
  }
}

/**
 * Unlocked CLI runner handed to a {@link BrowserSessionManager.runExclusive}
 * task: it executes inside the already-held per-scope command slot, so a task
 * may call it repeatedly without re-entering the queue.
 */
export type BrowserSlotRunner = (
  args: string[],
  options?: BrowserExecuteOptions,
) => Promise<BrowserResult>;

/** Read-only view of one managed session. */
export interface ManagedBrowserSession {
  readonly ref: WorkspaceRef;
  /** `project:<folderId>` / `conversation:<id>` - safe to log. */
  readonly scopeKey: string;
  readonly sessionName: string;
  readonly profileDir: string;
  readonly lastUsedAt: number;
}

export interface BrowserSessionManagerOptions {
  /** Profiles root; defaults to the install's `DATA_DIR`. */
  dataDir?: string;
  /** Parent environment the child env is derived from. */
  env?: NodeJS.ProcessEnv;
  /** Live-daemon cap; defaults to {@link BROWSER_MAX_DAEMONS}. */
  maxDaemons?: number;
  /** Idle window; defaults to {@link BROWSER_IDLE_TIMEOUT_MS}. */
  idleTimeoutMs?: number;
  /** Reaper period; defaults to {@link BROWSER_REAP_INTERVAL_MS}. */
  reapIntervalMs?: number;
  /** Clock, injectable for the reaper tests. */
  now?: () => number;
  /** CLI runner, injectable so tests never launch a browser. */
  runCli?: BrowserCommandRunner;
  /** Conversation -> canonical scope; the read-only resolver by default. */
  resolveScopeRef?: (conversationId: string) => Promise<WorkspaceRef>;
  /** Start the idle reaper on first use; tests with a fake clock pass false. */
  startReaper?: boolean;
}

/** Mutable bookkeeping behind one managed session. */
interface SessionEntry {
  ref: WorkspaceRef;
  scopeKey: string;
  sessionName: string;
  profileDir: string;
  lastUsedAt: number;
  /** Monotonic LRU order; immune to equal millisecond timestamps. */
  touchSeq: number;
  /** Commands pending or running: the reaper, LRU and close never act under one. */
  inFlight: number;
  /** A close requested while busy; the last finisher performs it. */
  pendingClose: BrowserCloseReason | null;
}

export class BrowserSessionManager {
  private readonly dataDir: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly maxDaemons: number;
  private readonly idleTimeoutMs: number;
  private readonly reapIntervalMs: number;
  private readonly now: () => number;
  private readonly runCli: BrowserCommandRunner;
  private readonly resolveScopeRef: (conversationId: string) => Promise<WorkspaceRef>;
  private readonly reaperEnabled: boolean;

  private readonly sessions = new Map<string, SessionEntry>();
  /** One execution tail per scope: commands of a scope never overlap. */
  private readonly commandTails = new Map<string, Promise<unknown>>();
  private touchCounter = 0;
  private reaperTimer: ReturnType<typeof setInterval> | null = null;
  private shuttingDown = false;
  private shutdownPromise: Promise<number> | null = null;
  /** Serializes lifecycle mutations; commands run outside it. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: BrowserSessionManagerOptions = {}) {
    this.dataDir = options.dataDir ?? DATA_DIR;
    this.env = options.env ?? process.env;
    this.maxDaemons = options.maxDaemons ?? BROWSER_MAX_DAEMONS;
    this.idleTimeoutMs = options.idleTimeoutMs ?? BROWSER_IDLE_TIMEOUT_MS;
    this.reapIntervalMs = options.reapIntervalMs ?? BROWSER_REAP_INTERVAL_MS;
    this.now = options.now ?? Date.now;
    this.runCli = options.runCli ?? defaultBrowserCommandRunner;
    this.resolveScopeRef =
      options.resolveScopeRef ??
      (async (conversationId) => (await resolveWorkspaceScopeRef(conversationId)).ref);
    this.reaperEnabled = options.startReaper ?? true;
  }

  /** True once teardown started; no new session may be created from then on. */
  isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  /** Current sessions, least recently used first. */
  listSessions(): ManagedBrowserSession[] {
    return [...this.sessions.values()]
      .sort((a, b) => a.touchSeq - b.touchSeq)
      .map((entry) => this.snapshot(entry));
  }

  /**
   * Resolve a conversation id through the read-only scope resolver, then
   * ensure its session - a project chat lands on the project's shared scope.
   */
  async ensureSessionForConversation(conversationId: string): Promise<ManagedBrowserSession> {
    const ref = await this.resolveScopeRef(conversationId);
    return this.ensureSession(ref);
  }

  /**
   * Resolve a conversation to its canonical browser scope through the same
   * read-only resolver every command uses. The tool layer needs the ref itself
   * for tab operations; it never receives a session name or path.
   */
  resolveConversationScope(conversationId: string): Promise<WorkspaceRef> {
    return this.resolveScopeRef(conversationId);
  }

  /**
   * Ensure a scope has a managed session (creating its profile directory and
   * runtime config on first use) and mark it recently used.
   *
   * Throws {@link BrowserSessionManagerError} with code `shutting_down` once
   * teardown started; the profile directory is not created in that case.
   */
  ensureSession(ref: WorkspaceRef): Promise<ManagedBrowserSession> {
    return this.serialize(async () => this.snapshot(await this.acquire(ref)));
  }

  /**
   * Bump a scope's activity clock. Called for every user or agent browser
   * command, including Canvas input forwarded over the WebSocket. Returns
   * false when the scope is not managed (or the manager is shutting down).
   */
  activity(ref: WorkspaceRef): boolean {
    if (this.shuttingDown) return false;
    const entry = this.sessions.get(workspaceRefKey(ref));
    if (!entry) return false;
    this.touch(entry);
    return true;
  }

  /**
   * Run one typed CLI command inside a scope's managed session, counting it
   * as activity. The manager prepends the session selector, so `args` never
   * carries a session/profile flag of its own.
   *
   * The scope is marked busy before the command queues, so a reaper, LRU
   * eviction or close can never observe it as idle while the command is
   * pending. Execution for the same scope is serialized through a per-scope
   * tail and runs one at a time; different scopes stay independent. Returns
   * the tool-visible {@link BrowserResult}: a screenshot's host path is
   * registered with the media store and scrubbed here, exactly once, for the
   * managed path. Cancellation is threaded down to the CLI process.
   *
   * One command is the simplest compound operation, so this delegates to
   * {@link runExclusive} rather than keeping a second copy of the busy-count,
   * tail and deferred-close bookkeeping.
   */
  async runCommand(
    ref: WorkspaceRef,
    args: string[],
    options: BrowserExecuteOptions = {},
  ): Promise<BrowserResult> {
    return this.runExclusive(ref, (run) => run(args, options));
  }

  /**
   * Run a compound operation atomically inside one scope's command slot.
   *
   * The task holds the same per-scope tail {@link runCommand} uses, for its
   * whole duration: another TBAi-issued command for that scope cannot
   * interleave between the task's own CLI calls (list -> validate -> execute
   * stays one unit). Different scopes remain independent.
   *
   * `run` is UNLOCKED: it executes directly in the already-held slot, so the
   * task may call it several times without re-entering the queue. The task must
   * NOT call `runCommand` or `runExclusive` for the same scope - that would
   * wait on its own tail and deadlock. Work on another scope is fine, and a
   * task that aborts the signal of the command holding the slot (takeover)
   * must do so from OUTSIDE the task.
   */
  async runExclusive<T>(
    ref: WorkspaceRef,
    task: (run: BrowserSlotRunner) => Promise<T>,
  ): Promise<T> {
    const entry = await this.serialize(async () => {
      const acquired = await this.acquire(ref);
      acquired.inFlight++;
      return acquired;
    });
    try {
      return await this.enqueueCommand(entry.scopeKey, async () => {
        const run: BrowserSlotRunner = async (args, options = {}) => {
          const result = await this.runCli(["--session", entry.sessionName, ...args], {
            env: this.sessionEnv(entry),
            timeoutMs: BROWSER_TIMEOUT_MS,
            signal: options.abortSignal ?? options.signal,
          });
          return browserResultFromCommand(args[0] ?? "unknown", result);
        };
        return task(run);
      });
    } finally {
      entry.inFlight--;
      if (entry.pendingClose && entry.inFlight === 0) {
        await this.closeDrained(entry);
      } else if (this.sessions.get(entry.scopeKey) === entry) {
        this.touch(entry);
      }
    }
  }

  /**
   * Run one typed command in the managed session for a conversation, resolving
   * its workspace scope server-side first. The model supplies only the
   * conversation id (tool context) - never a session name or path.
   */
  async runCommandForConversation(
    conversationId: string,
    args: string[],
    options: BrowserExecuteOptions = {},
  ): Promise<BrowserResult> {
    const ref = await this.resolveScopeRef(conversationId);
    return this.runCommand(ref, args, options);
  }

  /**
   * Close a scope's daemon (called when its last tab closes). The profile
   * directory is deliberately kept for the next open. Returns whether the
   * close was performed or accepted: while a command is in flight the close is
   * DEFERRED (a true answer means it will run when the command settles), so a
   * running CLI is never torn down under itself.
   */
  closeSession(ref: WorkspaceRef): Promise<boolean> {
    return this.serialize(async () => {
      const entry = this.sessions.get(workspaceRefKey(ref));
      if (!entry) return false;
      if (entry.inFlight > 0) {
        entry.pendingClose = "last_tab";
        logger.debug("browser", "browser.session_close_deferred", {
          scopeKey: entry.scopeKey,
          inFlight: entry.inFlight,
        });
        return true;
      }
      return this.closeEntry(entry, "last_tab");
    });
  }

  /**
   * Close managed sessions idle for the whole window. Public so a test can
   * drive it with a fake clock; the timer only calls this.
   */
  reapIdle(now: number = this.now()): Promise<string[]> {
    return this.serialize(async () => {
      if (this.shuttingDown) return [];
      const closed: string[] = [];
      const expired = [...this.sessions.values()]
        .filter((entry) => entry.inFlight === 0 && now - entry.lastUsedAt >= this.idleTimeoutMs)
        .sort((a, b) => a.touchSeq - b.touchSeq);
      for (const entry of expired) {
        // Re-check: a synchronous activity() bump may land between awaits.
        if (entry.inFlight > 0 || now - entry.lastUsedAt < this.idleTimeoutMs) continue;
        if (await this.closeEntry(entry, "idle")) closed.push(entry.scopeKey);
      }
      return closed;
    });
  }

  /**
   * Latch teardown and close every managed daemon. Idempotent: every caller
   * observes the first completion. Returns how many closes reported success.
   */
  shutdownAll(): Promise<number> {
    if (!this.shutdownPromise) {
      // Latch synchronously: a caller racing teardown must be refused before
      // any queued work could spawn.
      this.shuttingDown = true;
      this.stopReaper();
      this.shutdownPromise = this.serialize(async () => {
        const entries = [...this.sessions.values()];
        let closed = 0;
        for (const entry of entries) {
          if (await this.closeEntry(entry, "shutdown")) closed++;
        }
        logger.info("browser", "browser.sessions_shutdown", {
          closed,
          total: entries.length,
        });
        return closed;
      });
    }
    return this.shutdownPromise;
  }

  /** Create or touch one scope's entry; runs inside the lifecycle queue. */
  private async acquire(ref: WorkspaceRef): Promise<SessionEntry> {
    if (this.shuttingDown) {
      throw new BrowserSessionManagerError("shutting_down", "Browser sessions are shutting down");
    }
    const scopeKey = workspaceRefKey(ref);
    const existing = this.sessions.get(scopeKey);
    if (existing) {
      // New work supersedes a deferred last-tab close.
      existing.pendingClose = null;
      this.touch(existing);
      return existing;
    }

    while (this.sessions.size >= this.maxDaemons) {
      const victim = this.leastRecentlyUsedIdle();
      if (!victim) {
        throw new BrowserSessionManagerError(
          "capacity",
          `Browser daemon cap (${this.maxDaemons}) reached and every session is busy`,
        );
      }
      logger.debug("browser", "browser.session_evicted", {
        scopeKey: victim.scopeKey,
        reason: "lru",
      });
      await this.closeEntry(victim, "lru");
    }

    const profileDir = browserProfileDir(ref, this.dataDir);
    fs.mkdirSync(profileDir, { recursive: true });
    ensureBrowserRuntimeConfig(this.dataDir);
    const entry: SessionEntry = {
      ref,
      scopeKey,
      sessionName: browserSessionName(ref),
      profileDir,
      lastUsedAt: this.now(),
      touchSeq: ++this.touchCounter,
      inFlight: 0,
      pendingClose: null,
    };
    this.sessions.set(scopeKey, entry);
    this.ensureReaper();
    logger.debug("browser", "browser.session_opened", {
      scopeKey,
      daemons: this.sessions.size,
    });
    return entry;
  }

  /** Least recently used entry with no command in flight (never a busy one). */
  private leastRecentlyUsedIdle(): SessionEntry | null {
    let victim: SessionEntry | null = null;
    for (const entry of this.sessions.values()) {
      if (entry.inFlight > 0) continue;
      if (!victim || entry.touchSeq < victim.touchSeq) victim = entry;
    }
    return victim;
  }

  /**
   * Remove an entry and close its daemon. The map delete happens first, so a
   * concurrent `activity()` can never revive a session being closed. An entry
   * already removed by another close is not closed twice. Failures are
   * logged, never thrown: a missing or hung CLI must not block shutdown.
   */
  private async closeEntry(entry: SessionEntry, reason: BrowserCloseReason): Promise<boolean> {
    if (this.sessions.get(entry.scopeKey) !== entry) return false;
    this.sessions.delete(entry.scopeKey);
    let ok = false;
    try {
      const result = await this.runCli(["--session", entry.sessionName, "close"], {
        env: this.sessionEnv(entry),
        timeoutMs: BROWSER_CLOSE_TIMEOUT_MS,
      });
      ok = result.exitCode === 0;
      if (!ok) {
        logger.warn("browser", "browser.session_close_failed", {
          scopeKey: entry.scopeKey,
          reason,
          exitCode: result.exitCode,
        });
      }
    } catch (error) {
      logger.warn("browser", "browser.session_close_failed", {
        scopeKey: entry.scopeKey,
        reason,
        ...normalizeError(error),
      });
    }
    return ok;
  }

  /**
   * Perform a deferred close once its command settled. Re-checks under the
   * lifecycle queue: a new acquire may have cancelled the pending close, and
   * a second command may have started on the same entry.
   */
  private closeDrained(entry: SessionEntry): Promise<boolean> {
    return this.serialize(async () => {
      if (entry.inFlight > 0) return false;
      if (this.sessions.get(entry.scopeKey) !== entry) return false;
      const reason = entry.pendingClose;
      if (!reason) return false;
      entry.pendingClose = null;
      return this.closeEntry(entry, reason);
    });
  }

  /** The complete child environment for one managed session. */
  private sessionEnv(entry: SessionEntry): Record<string, string> {
    return browserSessionEnv(
      {
        sessionName: entry.sessionName,
        profileDir: entry.profileDir,
        configPath: browserRuntimeConfigPath(this.dataDir),
      },
      this.env,
    );
  }

  private touch(entry: SessionEntry): void {
    entry.lastUsedAt = this.now();
    entry.touchSeq = ++this.touchCounter;
  }

  private snapshot(entry: SessionEntry): ManagedBrowserSession {
    return {
      ref: entry.ref,
      scopeKey: entry.scopeKey,
      sessionName: entry.sessionName,
      profileDir: entry.profileDir,
      lastUsedAt: entry.lastUsedAt,
    };
  }

  private ensureReaper(): void {
    if (!this.reaperEnabled || this.reaperTimer || this.shuttingDown) return;
    this.reaperTimer = setInterval(() => {
      void this.reapIdle().catch((error: unknown) => {
        logger.warn("browser", "browser.reaper_failed", { ...normalizeError(error) });
      });
    }, this.reapIntervalMs);
    // A maintenance timer never keeps the process alive.
    this.reaperTimer.unref?.();
  }

  private stopReaper(): void {
    if (!this.reaperTimer) return;
    clearInterval(this.reaperTimer);
    this.reaperTimer = null;
  }

  /** Chain onto the lifecycle queue; a failed task never blocks the next. */
  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * Chain onto a scope's command tail: commands of one scope execute one at a
   * time, in arrival order, while different scopes run independently. The
   * tail is removed once it drains, and a failed command never blocks the
   * next one.
   */
  private enqueueCommand<T>(scopeKey: string, task: () => Promise<T>): Promise<T> {
    const previous = this.commandTails.get(scopeKey) ?? Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.commandTails.set(scopeKey, tail);
    void tail.then(() => {
      if (this.commandTails.get(scopeKey) === tail) this.commandTails.delete(scopeKey);
    });
    return run;
  }
}

/** The process-wide manager: one daemon policy for every workspace scope. */
export const browserSessionManager = new BrowserSessionManager();
