/**
 * Testable state machine for the Dockview workspace controller.
 *
 * All event handling, relocation detection, definitive close confirmation,
 * reconciliation and persistence gating live here behind a minimal structural
 * API surface, so the behavior can be driven with a fake DockviewApi in unit
 * tests. `DockviewWorkspace.tsx` is a thin React adapter that supplies the real
 * API, persistence functions and timers.
 *
 * Relocation uses TWO signals (plan §4b): `onDidMovePanel` marks the panel, and
 * a settled `onDidMutateLayout` with `kind:'move'` confirms the relocation. A
 * suspected close is only applied after the enclosing mutation settles AND the
 * panel is genuinely absent from `api.panels` / `api.getPanel(id)`.
 */
import type {
  SerializedDockview,
  LayoutChangeEvent,
  DockviewActivePanelChangeEvent,
  DockviewApi,
  DockviewOrigin,
} from "dockview-react";
import {
  componentForContentType,
  contentTypeForTabKey,
  createPanelParams,
  parsePanelParams,
  type PanelParams,
} from "./dockviewParams";
import { desiredPanelKeys, diffPanelKeys } from "./panelRegistry";
import { parseTabKey } from "../chat/state/chatTabs";

/** Minimal panel identity the controller needs from a Dockview panel. */
export interface PanelRef {
  readonly id: string;
  readonly params?: unknown;
}

/** Derive the canonical tabKey from a panel's live params, falling back to panel.id. */
export function panelTabKey(panel: PanelRef): string {
  const params = parsePanelParams(panel.params);
  return params?.tabKey ?? panel.id;
}

/** The subset of `addPanel` options the controller uses. */
export interface AddPanelOptionsLike {
  id: string;
  component: string;
  params: PanelParams;
  renderer: "always";
}

/** Coarse mutation kinds (mirrors Dockview's `DockviewLayoutMutationKind`). */
export type MutationKind =
  | "add"
  | "remove"
  | "move"
  | "float"
  | "popout"
  | "maximize"
  | "tab-group"
  | "load"
  | "clear";

/** A disposable event subscription. */
export interface Disposable {
  dispose(): void;
}

/**
 * Structural surface of `DockviewApi` used by the controller. The real API
 * satisfies it through the thin adapter in `DockviewWorkspace.tsx`; tests
 * implement it with a fake. `removePanelById` is an adapter seam so the heavy
 * `IDockviewPanel` type never leaks into this module.
 */
export interface DockviewControllerApi {
  readonly panels: readonly PanelRef[];
  getPanel(id: string): PanelRef | undefined;
  addPanel(options: AddPanelOptionsLike): unknown;
  removePanelById(id: string): void;
  /** Focus an existing panel programmatically (adapter calls `panel.api.setActive()`). */
  setActivePanelById(id: string): void;
  toJSON(): SerializedDockview;
  fromJSON(data: SerializedDockview, options?: { reuseExistingPanels: boolean }): void;
  onDidMovePanel(listener: (event: { panel: PanelRef }) => void): Disposable;
  onWillMutateLayout(
    listener: (event: { kind: MutationKind; origin: DockviewOrigin }) => void,
  ): Disposable;
  onDidMutateLayout(
    listener: (event: { kind: MutationKind; origin: DockviewOrigin }) => void,
  ): Disposable;
  onDidAddPanel(listener: (panel: PanelRef) => void): Disposable;
  onDidRemovePanel(listener: (panel: PanelRef) => void): Disposable;
  onDidLayoutChange(listener: (event: LayoutChangeEvent) => void): Disposable;
  onDidLayoutFromJSON(listener: () => void): Disposable;
  onDidActivePanelChange(listener: (event: DockviewActivePanelChangeEvent) => void): Disposable;
}

/** Adapt the real `DockviewApi` to the controller's minimal structural surface. */
export function toControllerApi(api: DockviewApi): DockviewControllerApi {
  return {
    get panels() {
      return api.panels;
    },
    getPanel: (id) => api.getPanel(id),
    addPanel: (options) => api.addPanel(options),
    removePanelById: (id) => {
      const panel = api.getPanel(id);
      if (panel) api.removePanel(panel);
    },
    setActivePanelById: (id) => {
      const panel = api.getPanel(id);
      // `panel.api.setActive()` fires onDidActivePanelChange with origin 'api',
      // which the focus controller ignores — no URL/focus feedback loop.
      if (panel) panel.api.setActive();
    },
    toJSON: () => api.toJSON(),
    fromJSON: (data, options) => api.fromJSON(data, options),
    onDidMovePanel: (listener) => api.onDidMovePanel(listener),
    onWillMutateLayout: (listener) => api.onWillMutateLayout(listener),
    onDidMutateLayout: (listener) => api.onDidMutateLayout(listener),
    onDidAddPanel: (listener) => api.onDidAddPanel(listener),
    onDidRemovePanel: (listener) => api.onDidRemovePanel(listener),
    onDidLayoutChange: (listener) => api.onDidLayoutChange(listener),
    onDidLayoutFromJSON: (listener) => api.onDidLayoutFromJSON(listener),
    onDidActivePanelChange: (listener) => api.onDidActivePanelChange(listener),
  };
}

export interface DockviewControllerDeps {
  api: DockviewControllerApi;
  openTabKeys: readonly string[];
  onPanelClose?: (tabKey: string) => void;
  onActivePanelChange?: (tabKey: string | undefined, origin: DockviewOrigin) => void;
  /** Persist a serialized layout (debounced by the controller). */
  persist: (layout: SerializedDockview) => void;
  /** Return a saved layout to restore, or null for a safe default. */
  restore: () => SerializedDockview | null;
  /** Injectable microtask scheduler (defaults to `queueMicrotask`). */
  scheduleMicrotask?: (fn: () => void) => void;
  /** Injectable timer (defaults to global `setTimeout`). */
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  /** Injectable timer cancel (defaults to global `clearTimeout`). */
  clearTimeoutFn?: (handle: unknown) => void;
  /** Persist debounce window (defaults to the shared constant). */
  debounceMs?: number;
}

/** Reasons serialized by `toJSON()` and therefore worth persisting. */
const PERSIST_REASONS = [
  "geometry",
  "structure",
  "activePanel",
  "panelTitle",
  "panelParameters",
] as const;

/**
 * Canonical panel keys are read from `panel.params.tabKey` (falling back to
 * `panel.id`). Draft panels receive an immutable `draft:<draftId>` panel ID
 * and update `params.tabKey` + `params.contentType` in place via Dockview's
 * `api.updateParameters()` when materialized so live runtimes never remount.
 */

/** Drive the Dockview event state machine independently of React. */
export class DockviewController {
  private readonly api: DockviewControllerApi;
  private readonly deps: DockviewControllerDeps;
  private readonly microtask: (fn: () => void) => void;
  private readonly setTimeoutFn: (fn: () => void, ms: number) => unknown;
  private readonly clearTimeoutFn: (handle: unknown) => void;
  private readonly debounceMs: number;
  private readonly disposables: Disposable[] = [];

  private openTabKeys: string[];
  /** Last mapped desired set pushed to reconciliation (idempotency guard). */
  private lastDesiredKeys: string[] | null = null;
  /**
   * True from construction until the initial restore settles. Key updates that
   * arrive before `start()` must not reconcile panels into the empty Dockview:
   * the restore would then merge the saved groups into the already-built group.
   */
  private restoreGuard = true;
  private mutationDepth = 0;
  /** Signal 1: panels reported moved by `onDidMovePanel`. */
  private pendingMoveIds = new Set<string>();
  /** Signal 2: confirmed by a settled `onDidMutateLayout(kind:'move')`. */
  private confirmedRelocations = new Set<string>();
  /** panel.id -> canonical tabKey captured at removal time. */
  private suspectedCloses = new Map<string, string>();
  private closedByUser = new Set<string>();
  private persistHandle: unknown = null;
  private disposed = false;

  /** Create a controller with injected API, persistence and scheduling seams. */
  constructor(deps: DockviewControllerDeps) {
    this.deps = deps;
    this.api = deps.api;
    this.openTabKeys = [...deps.openTabKeys];
    this.microtask = deps.scheduleMicrotask ?? ((fn) => queueMicrotask(fn));
    this.setTimeoutFn = deps.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimeoutFn =
      deps.clearTimeoutFn ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.debounceMs = deps.debounceMs ?? 250;
    // The initial set is already reconciled by `start()`; the first
    // `setOpenTabKeys` of an equivalent mapped set needs no second pass.
    this.lastDesiredKeys = this.desiredKeys();
  }

  /** Canonical panel keys for the current tab set. */
  private desiredKeys(): string[] {
    return desiredPanelKeys(this.openTabKeys);
  }

  /** Find a mounted panel by its live `params.tabKey` (fallback `panel.id`). */
  private findPanelByTabKey(tabKey: string): PanelRef | undefined {
    return this.api.panels.find((p) => panelTabKey(p) === tabKey) ?? this.api.getPanel(tabKey);
  }

  /** Subscribe to Dockview events and restore (or build) the initial layout. */
  start(): void {
    this.disposables.push(
      this.api.onDidMovePanel((event) => this.onDidMovePanel(event)),
      this.api.onWillMutateLayout((event) => this.onWillMutateLayout(event)),
      this.api.onDidMutateLayout((event) => this.onDidMutateLayout(event)),
      this.api.onDidAddPanel(() => this.scheduleSettledWork()),
      this.api.onDidRemovePanel((panel) => this.onDidRemovePanel(panel)),
      this.api.onDidLayoutChange((event) => this.onDidLayoutChange(event)),
      this.api.onDidLayoutFromJSON(() => this.onDidLayoutFromJSON()),
      this.api.onDidActivePanelChange((event) => this.onDidActivePanelChange(event)),
    );

    this.restoreGuard = true;
    const saved = this.deps.restore();
    let applied = false;
    if (saved) {
      try {
        this.api.fromJSON(saved, { reuseExistingPanels: true });
        applied = true;
      } catch {
        applied = false;
      }
    }
    if (applied) {
      // Fallback: `onDidLayoutFromJSON` normally clears the guard, but clear it
      // here too in case the event is not emitted by a given version/implementation.
      this.microtask(() => this.clearRestoreGuardAndSettle());
    } else {
      for (const tabKey of this.desiredKeys()) {
        if (!this.findPanelByTabKey(tabKey)) this.addPanelForTabKey(tabKey);
      }
      this.restoreGuard = false;
      this.microtask(() => this.runSettledWork());
    }
  }

  /** Update canonical open tab keys (called when chatTabs changes). */
  setOpenTabKeys(tabKeys: readonly string[]): void {
    this.openTabKeys = [...tabKeys];
    const desired = new Set(this.openTabKeys);
    for (const id of [...this.closedByUser]) {
      if (!desired.has(id)) this.closedByUser.delete(id);
    }
    // Idempotent: compare the MAPPED desired keys (the draft alias can collapse
    // several raw keys onto one panel), so a re-push of the same set - the
    // every-render effect does exactly that - schedules no reconciliation.
    const mapped = this.desiredKeys();
    if (
      this.lastDesiredKeys !== null &&
      mapped.length === this.lastDesiredKeys.length &&
      mapped.every((key, index) => key === this.lastDesiredKeys![index])
    ) {
      return;
    }
    this.lastDesiredKeys = mapped;
    // A canonical-key change (e.g. a conversation added to shared membership)
    // must reconcile the panel set. No Dockview event fires for a store change,
    // so without this the newly-open conversation never gets a panel.
    this.scheduleSettledWork();
  }

  /**
   * Focus the panel for canonical `tabKey`, opening it first when absent.
   * Looks up mounted panels by live `params.tabKey` so materialized drafts
   * (whose immutable Dockview id is `draft:<id>`) are addressed directly.
   */
  focusOrOpen(tabKey: string): void {
    if (this.disposed || !parseTabKey(tabKey)) return;
    const existing = this.findPanelByTabKey(tabKey);
    if (!this.desiredKeys().includes(tabKey)) {
      if (existing) this.api.setActivePanelById(existing.id);
      return;
    }
    if (!existing) this.addPanelForTabKey(tabKey);
    const target = this.findPanelByTabKey(tabKey);
    if (target) this.api.setActivePanelById(target.id);
  }

  /** Unsubscribe, flush a pending layout write, and cancel pending work. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const disposable of this.disposables) disposable.dispose();
    this.disposables.length = 0;
    this.flushPendingPersist();
  }

  /**
   * Persist the last layout once when a debounced write is still pending, then
   * cancel it. Teardown must not lose the final change, and must never throw:
   * dispose runs from React cleanup and window-unload paths.
   */
  private flushPendingPersist(): void {
    if (this.persistHandle === null) return;
    this.clearTimeoutFn(this.persistHandle);
    this.persistHandle = null;
    // Same gate as the debounced callback: a layout seen during restore is
    // not a user change and is never written.
    if (this.restoreGuard) return;
    try {
      this.deps.persist(this.api.toJSON());
    } catch {
      // A persistence failure must not break teardown.
    }
  }

  private addPanelForTabKey(tabKey: string): void {
    const contentType = contentTypeForTabKey(tabKey);
    if (!contentType) return;
    const params = createPanelParams(tabKey);
    if (!params) return;
    this.api.addPanel({
      id: tabKey,
      component: componentForContentType(contentType),
      params,
      renderer: "always",
    });
  }

  private reconcilePanels(): void {
    if (this.restoreGuard) return;
    const currentByKey = new Map<string, PanelRef>();
    for (const panel of this.api.panels) {
      currentByKey.set(panelTabKey(panel), panel);
    }
    const current = [...currentByKey.keys()];
    const desired = this.desiredKeys();
    const { toAdd, toRemove } = diffPanelKeys(current, desired);

    for (const key of toRemove) {
      const panel = currentByKey.get(key);
      if (!panel || this.confirmedRelocations.has(panel.id)) continue;
      this.api.removePanelById(panel.id);
    }
    for (const key of toAdd) {
      if (this.closedByUser.has(key)) continue;
      if (this.findPanelByTabKey(key)) continue;
      this.addPanelForTabKey(key);
    }
  }

  private confirmSuspectedCloses(): void {
    if (this.mutationDepth > 0 || this.suspectedCloses.size === 0) return;
    const present = new Set(this.api.panels.map((panel) => panel.id));
    for (const [id, tabKey] of this.suspectedCloses) {
      // A confirmed relocation is never a close, and a panel still in the
      // registry is not a close — even if add/remove fired during a move.
      if (this.confirmedRelocations.has(id)) continue;
      if (present.has(id) || this.api.getPanel(id)) continue;
      if (!parseTabKey(tabKey)) continue;

      // A panel removed by reconciliation because the conversation was closed
      // ELSEWHERE is not a user close. `setOpenTabKeys` already dropped it from
      // the canonical set before reconcilePanels removed it.
      if (!this.desiredKeys().includes(tabKey)) continue;

      this.closedByUser.add(tabKey);
      this.deps.onPanelClose?.(tabKey);
    }
    this.suspectedCloses.clear();
  }

  private runSettledWork(): void {
    if (this.disposed || this.mutationDepth > 0) return;
    this.confirmSuspectedCloses();
    this.reconcilePanels();
    // Markers are valid only for the mutation that produced them.
    this.confirmedRelocations.clear();
    this.pendingMoveIds.clear();
  }

  private scheduleSettledWork(): void {
    this.microtask(() => this.runSettledWork());
  }

  private onDidMovePanel(event: { panel: PanelRef }): void {
    // Signal 1 only. Promotion to a confirmed relocation requires the settled
    // `onDidMutateLayout(kind:'move')` signal below.
    this.pendingMoveIds.add(event.panel.id);
    this.scheduleSettledWork();
  }

  private onWillMutateLayout(_event: { kind: MutationKind; origin: DockviewOrigin }): void {
    this.mutationDepth += 1;
  }

  private onDidMutateLayout(event: { kind: MutationKind; origin: DockviewOrigin }): void {
    this.mutationDepth = Math.max(0, this.mutationDepth - 1);
    if (event.kind === "move") {
      // Signal 2: the enclosing mutation was a move. Promote every panel
      // marked by onDidMovePanel into a confirmed relocation; these markers
      // survive until the mutation settles and settled work runs.
      for (const id of this.pendingMoveIds) this.confirmedRelocations.add(id);
      this.pendingMoveIds.clear();
    }
    this.scheduleSettledWork();
  }

  private onDidRemovePanel(panel: PanelRef): void {
    // Suspect a close, but never act here. Confirmation is deferred until the
    // mutation settles and genuine absence is verified.
    this.suspectedCloses.set(panel.id, panelTabKey(panel));
    this.scheduleSettledWork();
  }

  private onDidLayoutChange(event: LayoutChangeEvent): void {
    if (this.restoreGuard) return;
    const relevant = PERSIST_REASONS.some((reason) => event.reasons.has(reason));
    if (!relevant) return;
    this.schedulePersist();
  }

  private onDidLayoutFromJSON(): void {
    this.microtask(() => this.clearRestoreGuardAndSettle());
  }

  private clearRestoreGuardAndSettle(): void {
    this.restoreGuard = false;
    this.runSettledWork();
  }

  private onDidActivePanelChange(event: DockviewActivePanelChangeEvent): void {
    const tabKey = event.panel ? panelTabKey(event.panel) : undefined;
    this.deps.onActivePanelChange?.(tabKey, event.origin);
    this.schedulePersist();
  }

  private schedulePersist(): void {
    if (this.persistHandle !== null) this.clearTimeoutFn(this.persistHandle);
    this.persistHandle = this.setTimeoutFn(() => {
      this.persistHandle = null;
      if (this.disposed || this.restoreGuard) return;
      this.deps.persist(this.api.toJSON());
    }, this.debounceMs);
  }
}
