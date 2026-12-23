import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { WorkspaceRef } from "@shared/workspaceRef";
import {
  normalizeBrowserUrl,
  parseWorkspaceRef,
  parseWorkspaceRefKey,
  workspaceRefKey,
} from "./scopeRef";

/**
 * The right workbench's own tab/scope model - UI state only.
 *
 * Ownership: one bucket per `WorkspaceRef` (`project:<folderId>` or
 * `conversation:<id>`), never per chat tab and never per Dockview panel. Two
 * chats in one registered project therefore share a bucket; every simple chat
 * has its own. `desktopLayout` owns only the panel's visibility and width: a
 * corrupt payload here resets THIS store and never touches that one.
 *
 * Persistence is versioned and device-local, and hydration is strict: unknown
 * scope keys, malformed tabs and dangling active-tab ids are dropped rather
 * than reinterpreted. Pruning of stale scopes happens only after CONFIRMED
 * server answers (see `pruneProjectScopes` / `pruneConversationScope`), never
 * during hydration.
 */

/** Stable identity of one artifact popped out of a chat message. */
export interface ArtifactRef {
  conversationId: string;
  messageId: string;
  partId: string;
}

/** Per-tab Artifact view: rendered preview, source code, or both. */
export type ArtifactView = "preview" | "code" | "split";

/** Per-tab Artifact viewport preset. */
export type ArtifactViewportPreset = "fit" | "desktop" | "tablet" | "phone";

/**
 * Who opened a Browser tab. Non-authoritative metadata for the UI only: it
 * never decides whether a tab exists (the live native list does).
 */
export type BrowserTabOwner = "user" | "agent";

/** A Browser tab record. `agentBrowserTabRef` is filled by P3 (Agent Browser). */
export interface BrowserTabRecord {
  /** `workbench:<uuid>` - this store's own id, never a Dockview/chat id. */
  id: string;
  kind: "browser";
  /** http(s) URL, or "" for a blank new tab. */
  url: string;
  title?: string;
  /** Agent Browser's stable CDP target id; the sync identity. */
  agentBrowserTabRef?: string;
  /** Opened by the user or the agent; a label, never an existence source. */
  owner?: BrowserTabOwner;
}

/**
 * One live native tab as a relay `tabs` message reports it - only the fields
 * this store mirrors. Kept structural so the frontend never imports backend
 * types.
 */
export interface NativeBrowserTab {
  /** Stable CDP target id (never the ephemeral `t<N>` selector). */
  targetId: string;
  url?: string;
  title?: string;
  active?: boolean;
  owner?: BrowserTabOwner;
}

/**
 * An Artifact tab: one logical artifact with its ordered, immutable versions.
 *
 * Refs and small scalars only - code bodies stay in conversation storage. The
 * per-tab `view`/`viewportPreset` are the ONLY view state: activating another
 * tab or scope never changes them.
 */
export interface ArtifactTabRecord {
  /** Tab id (`artifact:` namespace). For a v1-migrated tab, the ref-derived id. */
  id: string;
  kind: "artifact";
  /** Logical artifact identity, shared by every version of this artifact. */
  artifactId: string;
  /** Immutable source refs, oldest first. Never rewritten in place. */
  versions: ArtifactRef[];
  /** Index into `versions`; always within range (strictly parsed). */
  selectedVersionIndex: number;
  view: ArtifactView;
  viewportPreset: ArtifactViewportPreset;
  title?: string;
}

export type WorkbenchTab = BrowserTabRecord | ArtifactTabRecord;

export interface ScopeBucket {
  tabs: WorkbenchTab[];
  activeTabId: string | null;
}

export interface BrowserTabInput {
  url: string;
  title?: string;
  /** Agent Browser's native tab ref (P3); focuses an existing record when set. */
  agentBrowserTabRef?: string;
  /** Explicit new instance: skip the same-URL reuse. */
  newTab?: boolean;
}

export interface RightPanelState {
  /** Open tabs per scope key. A scope absent from here has no tabs. */
  scopes: Record<string, ScopeBucket>;
  /** Explicit pin, or null for Follow active chat. */
  pinnedScopeRef: WorkspaceRef | null;

  /**
   * Open/focus a Browser tab in `scope`; returns its tab id, or null when a
   * non-empty URL is not a valid http(s) URL (a blank tab is always allowed).
   */
  openBrowserTab: (scope: WorkspaceRef, input: BrowserTabInput) => string | null;
  /** Open/focus an Artifact tab in `scope`; returns its tab id. */
  openArtifactTab: (scope: WorkspaceRef, ref: ArtifactRef, title?: string) => string;
  /**
   * Append `ref` as the next version of the artifact tab that is ACTIVE in
   * `scope` - the explicit target, never a title/proximity heuristic.
   *
   * A ref already among the versions is selected, not duplicated. The version
   * list is bounded to {@link MAX_ARTIFACT_VERSIONS}: the oldest versions are
   * pruned first, and the selected index follows.
   *
   * @returns False when the scope has no bucket or its active tab is not an
   *   Artifact tab (nothing is written).
   */
  appendVersionToActiveArtifact: (scope: WorkspaceRef, ref: ArtifactRef) => boolean;
  /**
   * Select one version of the Artifact tab `tabId` by 0-based index.
   *
   * The index is validated, never clamped: a non-integer or out-of-range index
   * is a no-op, as is a Browser tab, an unknown tab id or an unknown scope.
   * Other tabs and scopes are untouched.
   */
  selectArtifactVersion: (scope: WorkspaceRef, tabId: string, index: number) => void;
  /** Activate an existing tab; a no-op for an unknown id. */
  activateTab: (scope: WorkspaceRef, tabId: string) => void;
  /** Close one tab; the neighbour becomes active when it was the active one. */
  closeTab: (scope: WorkspaceRef, tabId: string) => void;
  /**
   * Mirror one live native tab list into `scope`'s Browser tabs: update
   * URL/title/owner of records matched by `agentBrowserTabRef` (the stable
   * target id), add native tabs the store has not seen, and drop Browser tabs
   * whose native tab is gone. Artifact tabs are never touched, and a scope
   * with no bucket is a no-op - sync evidence never invents state.
   */
  syncBrowserTabs: (scope: WorkspaceRef, nativeTabs: readonly NativeBrowserTab[]) => void;
  /** Set one Artifact tab's own view; other tabs and scopes are untouched. */
  setArtifactView: (scope: WorkspaceRef, tabId: string, view: ArtifactView) => void;
  /** Set one Artifact tab's own viewport preset; other tabs and scopes are untouched. */
  setViewportPreset: (scope: WorkspaceRef, tabId: string, preset: ArtifactViewportPreset) => void;
  pinScope: (ref: WorkspaceRef) => void;
  unpinScope: () => void;
  /**
   * CONFIRMED-ONLY pruning: call after the folder registry has loaded an
   * authoritative list. Removes project scopes absent from `confirmedFolderIds`
   * and clears a pin that points at one of them. Never call on a failed load.
   */
  pruneProjectScopes: (confirmedFolderIds: readonly string[]) => void;
  /** Remove exactly one project scope (and its pin) after a confirmed deletion. */
  pruneProjectScope: (folderId: string) => void;
  /**
   * CONFIRMED-ONLY pruning: call only when the server proved a conversation
   * gone (404). Removes THAT simple chat's bucket and pin; a project bucket is
   * shared with sibling chats and is deliberately never touched here.
   */
  pruneConversationScope: (conversationId: string) => void;
}

export const RIGHT_PANEL_STORE_KEY = "tbai:rightPanelStore";
/**
 * Persisted schema version. v2 moved the Artifact view/preset onto each
 * Artifact tab (`{ artifactId, versions, selectedVersionIndex, view,
 * viewportPreset }`) and retired the global `artifactView` field; v1 payloads
 * still hydrate through `parsePersistedRightPanel`.
 */
export const RIGHT_PANEL_STORE_VERSION = 2;

/** Every persisted Artifact view, in display order. */
export const ARTIFACT_VIEWS: readonly ArtifactView[] = ["preview", "code", "split"];

/** Every persisted Artifact viewport preset, in display order. */
export const ARTIFACT_VIEWPORT_PRESETS: readonly ArtifactViewportPreset[] = [
  "fit",
  "desktop",
  "tablet",
  "phone",
];

/** A newly opened Artifact tab starts on the rendered preview, fitted. */
export const DEFAULT_ARTIFACT_VIEW: ArtifactView = "preview";
export const DEFAULT_ARTIFACT_VIEWPORT_PRESET: ArtifactViewportPreset = "fit";

/**
 * How many versions one Artifact tab keeps. Every version is an immutable
 * source ref, so the bound is a memory/UI cap: appending past it prunes the
 * OLDEST version first.
 */
export const MAX_ARTIFACT_VERSIONS = 10;

/** Whether two source refs name the same fence (all three ids). */
export function artifactRefEquals(a: ArtifactRef, b: ArtifactRef): boolean {
  return (
    a.conversationId === b.conversationId && a.messageId === b.messageId && a.partId === b.partId
  );
}

/** Persisted subset: tabs and pin. Nothing transient, no global view state. */
export interface PersistedRightPanel {
  scopes: Record<string, ScopeBucket>;
  pinnedScopeRef: WorkspaceRef | null;
}

/**
 * The persisted projection of the store: open tabs and the pin only.
 * View state lives inside each Artifact tab record, never beside it.
 */
export function persistedRightPanel(state: {
  scopes: Record<string, ScopeBucket>;
  pinnedScopeRef: WorkspaceRef | null;
}): PersistedRightPanel {
  return { scopes: state.scopes, pinnedScopeRef: state.pinnedScopeRef };
}

export function emptyScopeBucket(): ScopeBucket {
  return { tabs: [], activeTabId: null };
}

export function defaultPersistedRightPanel(): PersistedRightPanel {
  return { scopes: {}, pinnedScopeRef: null };
}

/** Canonical Artifact tab id - the ref IS the identity, so it can never drift. */
export function artifactTabId(ref: ArtifactRef): string {
  return `artifact:${encodeURIComponent(ref.conversationId)}/${encodeURIComponent(
    ref.messageId,
  )}/${encodeURIComponent(ref.partId)}`;
}

/** A fresh Browser tab id. Local to this store; never enters chat/Dockview. */
function createBrowserTabId(): string {
  return `workbench:${crypto.randomUUID()}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** A persisted owner is trusted only when it is one of the two known labels. */
function parseOwner(value: unknown): BrowserTabOwner | undefined {
  return value === "user" || value === "agent" ? value : undefined;
}

/** A persisted ArtifactRef is trusted only when all three ids are non-empty. */
function parseArtifactRef(value: unknown): ArtifactRef | null {
  if (!isRecord(value)) return null;
  const conversationId = value.conversationId;
  const messageId = value.messageId;
  const partId = value.partId;
  if (
    typeof conversationId !== "string" ||
    typeof messageId !== "string" ||
    typeof partId !== "string" ||
    !conversationId ||
    !messageId ||
    !partId
  ) {
    return null;
  }
  return { conversationId, messageId, partId };
}

/** A persisted Artifact view is trusted only when it is one of the known values. */
function parseArtifactView(value: unknown): ArtifactView | null {
  return ARTIFACT_VIEWS.find((view) => view === value) ?? null;
}

/** A persisted viewport preset is trusted only when it is one of the known values. */
function parseViewportPreset(value: unknown): ArtifactViewportPreset | null {
  return ARTIFACT_VIEWPORT_PRESETS.find((preset) => preset === value) ?? null;
}

/** Map the retired global v1 view onto a per-tab v2 view (`visual` -> `preview`). */
function migrateLegacyArtifactView(value: unknown): ArtifactView {
  return value === "code" ? "code" : "preview";
}

/**
 * Validate one persisted tab; invalid entries are dropped, never coerced.
 *
 * Both persisted Artifact shapes are accepted: a v1 record (`artifactRef`)
 * migrates to the v2 versioned record using the retired global view, while a
 * v2 record must carry its own well-formed view state.
 */
function parseTab(value: unknown, legacyArtifactView: ArtifactView): WorkbenchTab | null {
  if (!isRecord(value)) return null;
  if (value.kind === "browser") {
    if (typeof value.id !== "string" || !value.id.startsWith("workbench:")) return null;
    if (typeof value.url !== "string") return null;
    // The URL policy is re-validated on hydration: a persisted `file:` /
    // `javascript:` entry is dropped rather than hydrated into the
    // external-open button, and a valid URL is stored normalized so tab
    // identity survives a reload unchanged.
    const url = value.url.trim() === "" ? "" : normalizeBrowserUrl(value.url);
    if (url === null) return null;
    const title = optionalString(value.title);
    const agentBrowserTabRef = optionalString(value.agentBrowserTabRef);
    const owner = parseOwner(value.owner);
    return {
      id: value.id,
      kind: "browser",
      url,
      ...(title ? { title } : {}),
      ...(agentBrowserTabRef ? { agentBrowserTabRef } : {}),
      ...(owner ? { owner } : {}),
    };
  }
  if (value.kind === "artifact") {
    const title = optionalString(value.title);
    // v2 is told apart by `versions` - a v1 record never had it.
    if (Array.isArray(value.versions)) {
      // The tab id keeps the `artifact:` namespace (as Browser ids keep
      // `workbench:`); `artifactId` is store-owned and only checked non-empty
      // because its final format belongs to the P4 registry.
      if (typeof value.id !== "string" || !value.id.startsWith("artifact:")) return null;
      if (typeof value.artifactId !== "string" || !value.artifactId) return null;
      const versions: ArtifactRef[] = [];
      for (const rawRef of value.versions) {
        const ref = parseArtifactRef(rawRef);
        // One malformed version drops the whole record: silently skipping it
        // would shift `selectedVersionIndex` onto a different version.
        if (!ref) return null;
        versions.push(ref);
      }
      if (versions.length === 0) return null;
      const selectedVersionIndex = value.selectedVersionIndex;
      if (
        typeof selectedVersionIndex !== "number" ||
        !Number.isInteger(selectedVersionIndex) ||
        selectedVersionIndex < 0 ||
        selectedVersionIndex >= versions.length
      ) {
        return null;
      }
      const view = parseArtifactView(value.view);
      if (!view) return null;
      const viewportPreset = parseViewportPreset(value.viewportPreset);
      if (!viewportPreset) return null;
      return {
        id: value.id,
        kind: "artifact",
        artifactId: value.artifactId,
        versions,
        selectedVersionIndex,
        view,
        viewportPreset,
        ...(title ? { title } : {}),
      };
    }
    // v1: the id is recomputed from the ref (a persisted id can never point
    // the tab at a different message than the one it claims) and the retired
    // global view becomes this tab's own view.
    const artifactRef = parseArtifactRef(value.artifactRef);
    if (!artifactRef) return null;
    const id = artifactTabId(artifactRef);
    return {
      id,
      kind: "artifact",
      artifactId: id,
      versions: [artifactRef],
      selectedVersionIndex: 0,
      view: legacyArtifactView,
      viewportPreset: DEFAULT_ARTIFACT_VIEWPORT_PRESET,
      ...(title ? { title } : {}),
    };
  }
  return null;
}

/** Validate one persisted scope bucket. */
function parseBucket(value: unknown, legacyArtifactView: ArtifactView): ScopeBucket | null {
  if (!isRecord(value) || !Array.isArray(value.tabs)) return null;
  const tabs: WorkbenchTab[] = [];
  const seen = new Set<string>();
  for (const rawTab of value.tabs) {
    const tab = parseTab(rawTab, legacyArtifactView);
    if (!tab || seen.has(tab.id)) continue;
    seen.add(tab.id);
    tabs.push(tab);
  }
  const activeTabId =
    typeof value.activeTabId === "string" && tabs.some((tab) => tab.id === value.activeTabId)
      ? value.activeTabId
      : (tabs[0]?.id ?? null);
  return { tabs, activeTabId };
}

/**
 * Validate a persisted right-panel payload, of either schema version.
 *
 * A payload that is not an object - or whose `scopes` is not an object - is
 * treated as corrupt and resolves to the empty default store. Individual
 * invalid buckets/tabs are dropped while valid siblings survive, so one bad
 * entry cannot erase unrelated scopes. A v1 global `artifactView` is consumed
 * only while migrating v1 Artifact tabs and is never returned.
 */
export function parsePersistedRightPanel(value: unknown): PersistedRightPanel {
  if (!isRecord(value)) return defaultPersistedRightPanel();
  if (value.scopes !== undefined && !isRecord(value.scopes)) {
    return defaultPersistedRightPanel();
  }
  const legacyArtifactView = migrateLegacyArtifactView(value.artifactView);
  const scopes: Record<string, ScopeBucket> = {};
  for (const [key, rawBucket] of Object.entries(isRecord(value.scopes) ? value.scopes : {})) {
    if (!parseWorkspaceRefKey(key)) continue;
    const bucket = parseBucket(rawBucket, legacyArtifactView);
    if (bucket) scopes[key] = bucket;
  }
  return {
    scopes,
    pinnedScopeRef: parseWorkspaceRef(value.pinnedScopeRef),
  };
}

/** Replace one scope's bucket, keeping every other scope untouched. */
function withBucket(
  scopes: Record<string, ScopeBucket>,
  key: string,
  bucket: ScopeBucket,
): Record<string, ScopeBucket> {
  return { ...scopes, [key]: bucket };
}

/** Neighbour to activate after closing `tabId`: the next tab, else previous. */
function neighbourTabId(tabs: WorkbenchTab[], tabId: string): string | null {
  const index = tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return null;
  return (tabs[index + 1] ?? tabs[index - 1])?.id ?? null;
}

/**
 * Whether a Browser tab names something a browser session can act on.
 * A blank tab is address-entry only: it must not spawn Chromium or open the
 * relay until the user submits a URL or clicks a link.
 */
export function isBrowserTabLive(tab: BrowserTabRecord): boolean {
  return tab.agentBrowserTabRef !== undefined || tab.url.trim() !== "";
}

/**
 * Mirror one native tab onto a record. The URL policy is re-applied here: a
 * native page that is not http(s) (about:blank, chrome://, devtools://) keeps
 * the last addressable URL instead of putting a forbidden scheme in the store.
 * A missing title keeps the previous one; a non-empty one replaces it.
 */
function mergeNativeTab(tab: BrowserTabRecord, native: NativeBrowserTab): BrowserTabRecord {
  const url = normalizeBrowserUrl(native.url ?? "") ?? tab.url;
  const title = native.title ? native.title : tab.title;
  const owner = native.owner ?? tab.owner;
  if (url === tab.url && title === tab.title && owner === tab.owner) return tab;
  return {
    ...tab,
    url,
    ...(title ? { title } : {}),
    ...(owner ? { owner } : {}),
  };
}

/** A new store record for a native tab the store has never seen. */
function browserTabFromNative(native: NativeBrowserTab): BrowserTabRecord {
  return {
    id: createBrowserTabId(),
    kind: "browser",
    url: normalizeBrowserUrl(native.url ?? "") ?? "",
    ...(native.title ? { title: native.title } : {}),
    agentBrowserTabRef: native.targetId,
    ...(native.owner ? { owner: native.owner } : {}),
  };
}

/** The active tab a live native list names, if it maps to a stored record. */
function activeNativeTabId(
  nativeTabs: Iterable<NativeBrowserTab>,
  tabs: WorkbenchTab[],
): string | null {
  for (const native of nativeTabs) {
    if (!native.active) continue;
    const match = tabs.find(
      (tab) => tab.kind === "browser" && tab.agentBrowserTabRef === native.targetId,
    );
    return match?.id ?? null;
  }
  return null;
}

export const useRightPanelStore = create<RightPanelState>()(
  persist<RightPanelState, [], [], PersistedRightPanel>(
    (set) => ({
      ...defaultPersistedRightPanel(),

      openBrowserTab: (scope, input) => {
        const key = workspaceRefKey(scope);
        const normalized = normalizeBrowserUrl(input.url);
        // URL policy lives at the boundary: only http(s) (or a blank tab) can
        // ever enter a Browser record, so no `file:` page becomes a tab.
        if (input.url.trim() !== "" && normalized === null) return null;
        let tabId = "";
        set((state) => {
          const bucket = state.scopes[key] ?? emptyScopeBucket();
          const reuse =
            (input.agentBrowserTabRef
              ? bucket.tabs.find(
                  (tab) =>
                    tab.kind === "browser" && tab.agentBrowserTabRef === input.agentBrowserTabRef,
                )
              : undefined) ??
            (!input.newTab && normalized
              ? bucket.tabs.find(
                  (tab) =>
                    tab.kind === "browser" &&
                    normalizeBrowserUrl(tab.url) === normalized &&
                    // A tab carrying a different native ref is a different page
                    // instance; only the same (or absent) ref is reused.
                    (!input.agentBrowserTabRef ||
                      tab.agentBrowserTabRef === input.agentBrowserTabRef),
                )
              : undefined);
          if (reuse) {
            tabId = reuse.id;
            return { scopes: withBucket(state.scopes, key, { ...bucket, activeTabId: reuse.id }) };
          }
          const tab: BrowserTabRecord = {
            id: createBrowserTabId(),
            kind: "browser",
            url: normalized ?? input.url.trim(),
            ...(input.title ? { title: input.title } : {}),
            ...(input.agentBrowserTabRef ? { agentBrowserTabRef: input.agentBrowserTabRef } : {}),
          };
          tabId = tab.id;
          return {
            scopes: withBucket(state.scopes, key, {
              tabs: [...bucket.tabs, tab],
              activeTabId: tab.id,
            }),
          };
        });
        return tabId === "" ? null : tabId;
      },

      openArtifactTab: (scope, ref, title) => {
        const key = workspaceRefKey(scope);
        const id = artifactTabId(ref);
        set((state) => {
          const bucket = state.scopes[key] ?? emptyScopeBucket();
          if (bucket.tabs.some((tab) => tab.id === id)) {
            return { scopes: withBucket(state.scopes, key, { ...bucket, activeTabId: id }) };
          }
          const tab: ArtifactTabRecord = {
            id,
            kind: "artifact",
            artifactId: id,
            versions: [ref],
            selectedVersionIndex: 0,
            view: DEFAULT_ARTIFACT_VIEW,
            viewportPreset: DEFAULT_ARTIFACT_VIEWPORT_PRESET,
            ...(title ? { title } : {}),
          };
          return {
            scopes: withBucket(state.scopes, key, {
              tabs: [...bucket.tabs, tab],
              activeTabId: tab.id,
            }),
          };
        });
        return id;
      },

      appendVersionToActiveArtifact: (scope, ref) => {
        const key = workspaceRefKey(scope);
        let appended = false;
        set((state) => {
          const bucket = state.scopes[key];
          if (!bucket || bucket.activeTabId === null) return state;
          const target = bucket.tabs.find(
            (tab): tab is ArtifactTabRecord =>
              tab.id === bucket.activeTabId && tab.kind === "artifact",
          );
          if (!target) return state;
          appended = true;

          const existing = target.versions.findIndex((version) => artifactRefEquals(version, ref));
          if (existing >= 0) {
            // Dedupe: the same ref is selected, never stored twice.
            if (target.selectedVersionIndex === existing) return state;
            return {
              scopes: withBucket(state.scopes, key, {
                ...bucket,
                tabs: bucket.tabs.map((tab) =>
                  tab === target ? { ...tab, selectedVersionIndex: existing } : tab,
                ),
              }),
            };
          }

          const all = [...target.versions, ref];
          // Oldest pruning: keep the newest MAX_ARTIFACT_VERSIONS and move the
          // selection with the window so it stays on the version just added.
          const overflow = Math.max(0, all.length - MAX_ARTIFACT_VERSIONS);
          const versions = overflow > 0 ? all.slice(overflow) : all;
          const next: ArtifactTabRecord = {
            ...target,
            versions,
            selectedVersionIndex: versions.length - 1,
          };
          return {
            scopes: withBucket(state.scopes, key, {
              ...bucket,
              tabs: bucket.tabs.map((tab) => (tab === target ? next : tab)),
            }),
          };
        });
        return appended;
      },

      selectArtifactVersion: (scope, tabId, index) => {
        const key = workspaceRefKey(scope);
        set((state) => {
          const bucket = state.scopes[key];
          if (!bucket) return state;
          const target = bucket.tabs.find(
            (tab): tab is ArtifactTabRecord => tab.id === tabId && tab.kind === "artifact",
          );
          if (!target) return state;
          // Reject, never clamp: an out-of-range index is invalid input, and
          // silently selecting a neighbour would hide that.
          if (!Number.isInteger(index) || index < 0 || index >= target.versions.length) {
            return state;
          }
          if (target.selectedVersionIndex === index) return state;
          const tabs = bucket.tabs.map((tab) =>
            tab === target ? { ...tab, selectedVersionIndex: index } : tab,
          );
          return { scopes: withBucket(state.scopes, key, { ...bucket, tabs }) };
        });
      },

      activateTab: (scope, tabId) => {
        const key = workspaceRefKey(scope);
        set((state) => {
          const bucket = state.scopes[key];
          if (!bucket) return state;
          if (!bucket.tabs.some((tab) => tab.id === tabId)) return state;
          if (bucket.activeTabId === tabId) return state;
          return { scopes: withBucket(state.scopes, key, { ...bucket, activeTabId: tabId }) };
        });
      },

      closeTab: (scope, tabId) => {
        const key = workspaceRefKey(scope);
        set((state) => {
          const bucket = state.scopes[key];
          if (!bucket) return state;
          if (!bucket.tabs.some((tab) => tab.id === tabId)) return state;
          const tabs = bucket.tabs.filter((tab) => tab.id !== tabId);
          const activeTabId =
            bucket.activeTabId === tabId ? neighbourTabId(bucket.tabs, tabId) : bucket.activeTabId;
          return {
            scopes: withBucket(state.scopes, key, {
              tabs,
              activeTabId: tabs.length === 0 ? null : activeTabId,
            }),
          };
        });
      },

      syncBrowserTabs: (scope, nativeTabs) => {
        const key = workspaceRefKey(scope);
        set((state) => {
          const bucket = state.scopes[key];
          // A live list for a scope we know nothing about is not a reason to
          // invent state: the message may be stale or foreign.
          if (!bucket) return state;

          const natives = new Map<string, NativeBrowserTab>();
          for (const native of nativeTabs) natives.set(native.targetId, native);

          const tabs: WorkbenchTab[] = [];
          const claimed = new Set<string>();
          for (const tab of bucket.tabs) {
            if (tab.kind === "artifact") {
              // Sibling Artifact tabs are never part of browser reconciliation.
              tabs.push(tab);
              continue;
            }
            if (tab.agentBrowserTabRef) {
              const native = natives.get(tab.agentBrowserTabRef);
              // A ref the live list no longer reports is a natively closed tab.
              if (!native) continue;
              claimed.add(native.targetId);
              tabs.push(mergeNativeTab(tab, native));
              continue;
            }
            // A local placeholder (no native identity yet): attach a same-URL
            // native tab instead of mirroring it as a duplicate.
            const url = normalizeBrowserUrl(tab.url);
            const match = url
              ? [...natives.values()].find(
                  (native) =>
                    !claimed.has(native.targetId) && normalizeBrowserUrl(native.url ?? "") === url,
                )
              : undefined;
            if (!match) {
              tabs.push(tab);
              continue;
            }
            claimed.add(match.targetId);
            tabs.push({ ...mergeNativeTab(tab, match), agentBrowserTabRef: match.targetId });
          }

          for (const native of natives.values()) {
            if (!claimed.has(native.targetId)) tabs.push(browserTabFromNative(native));
          }

          // The native active tab is authoritative; a tab removed from under
          // the active selection moves to its old neighbour.
          let activeTabId = activeNativeTabId(natives.values(), tabs) ?? bucket.activeTabId;
          if (activeTabId !== null && !tabs.some((tab) => tab.id === activeTabId)) {
            const neighbour = neighbourTabId(bucket.tabs, activeTabId);
            activeTabId =
              (neighbour && tabs.some((tab) => tab.id === neighbour) ? neighbour : null) ??
              tabs[0]?.id ??
              null;
          }
          if (tabs.length === 0) activeTabId = null;

          // A repeated `tabs` message with no change must not churn the store.
          const unchanged =
            activeTabId === bucket.activeTabId &&
            tabs.length === bucket.tabs.length &&
            tabs.every((tab, index) => tab === bucket.tabs[index]);
          if (unchanged) return state;
          return { scopes: withBucket(state.scopes, key, { tabs, activeTabId }) };
        });
      },

      setArtifactView: (scope, tabId, view) => {
        const key = workspaceRefKey(scope);
        set((state) => {
          const bucket = state.scopes[key];
          if (!bucket) return state;
          const target = bucket.tabs.find(
            (tab): tab is ArtifactTabRecord => tab.id === tabId && tab.kind === "artifact",
          );
          if (!target) return state;
          if (target.view === view) return state;
          const tabs = bucket.tabs.map((tab) => (tab === target ? { ...tab, view } : tab));
          return { scopes: withBucket(state.scopes, key, { ...bucket, tabs }) };
        });
      },

      setViewportPreset: (scope, tabId, preset) => {
        const key = workspaceRefKey(scope);
        set((state) => {
          const bucket = state.scopes[key];
          if (!bucket) return state;
          const target = bucket.tabs.find(
            (tab): tab is ArtifactTabRecord => tab.id === tabId && tab.kind === "artifact",
          );
          if (!target) return state;
          if (target.viewportPreset === preset) return state;
          const tabs = bucket.tabs.map((tab) =>
            tab === target ? { ...tab, viewportPreset: preset } : tab,
          );
          return { scopes: withBucket(state.scopes, key, { ...bucket, tabs }) };
        });
      },

      pinScope: (ref) => set({ pinnedScopeRef: ref }),
      unpinScope: () => set({ pinnedScopeRef: null }),

      pruneProjectScopes: (confirmedFolderIds) => {
        const confirmed = new Set(confirmedFolderIds);
        set((state) => {
          const scopes: Record<string, ScopeBucket> = {};
          for (const [key, bucket] of Object.entries(state.scopes)) {
            const ref = parseWorkspaceRefKey(key);
            if (ref?.kind === "project" && !confirmed.has(ref.folderId)) continue;
            scopes[key] = bucket;
          }
          const pinned = state.pinnedScopeRef;
          const pinnedStale = pinned?.kind === "project" && !confirmed.has(pinned.folderId);
          if (Object.keys(scopes).length === Object.keys(state.scopes).length && !pinnedStale) {
            return state;
          }
          return { scopes, pinnedScopeRef: pinnedStale ? null : pinned };
        });
      },

      pruneProjectScope: (folderId) =>
        set((state) => {
          const key = `project:${folderId}`;
          const hasBucket = key in state.scopes;
          const pinnedHere =
            state.pinnedScopeRef?.kind === "project" && state.pinnedScopeRef.folderId === folderId;
          if (!hasBucket && !pinnedHere) return state;
          const scopes = { ...state.scopes };
          delete scopes[key];
          return { scopes, pinnedScopeRef: pinnedHere ? null : state.pinnedScopeRef };
        }),

      pruneConversationScope: (conversationId) => {
        const key = `conversation:${conversationId}`;
        set((state) => {
          const pinned = state.pinnedScopeRef;
          const pinnedStale =
            pinned?.kind === "conversation" && pinned.conversationId === conversationId;
          if (!(key in state.scopes) && !pinnedStale) return state;
          const scopes = { ...state.scopes };
          delete scopes[key];
          return { scopes, pinnedScopeRef: pinnedStale ? null : pinned };
        });
      },
    }),
    {
      name: RIGHT_PANEL_STORE_KEY,
      version: RIGHT_PANEL_STORE_VERSION,
      migrate: (persisted) => parsePersistedRightPanel(persisted),
      partialize: (state) => persistedRightPanel(state),
      merge: (persisted, current) => ({ ...current, ...parsePersistedRightPanel(persisted) }),
    },
  ),
);
