/**
 * State and handlers behind the Browser toolbar, device bar and action row.
 *
 * The surface component stays presentational: it binds refs and renders what
 * this hook returns. Everything that must be tested without a layout engine
 * (address parsing, history filtering, folding) lives in the pure sibling
 * modules; this hook only wires them to the relay snapshot, the scoped REST
 * routes and the right-panel store.
 *
 * Scope discipline: the tab and the `WorkspaceRef` handed in are the ACTIVE
 * scope's. History is keyed by that ref's stable key, every control route
 * carries that ref, and the Fix prompt is built from the active tab's own
 * console error, URL and title - no other scope's data is reachable here.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  RefObject,
} from "react";
import type { WorkspaceRef } from "@shared/workspaceRef";
import type { LucideIcon } from "lucide-react";
import {
  Check,
  Code2,
  Copy,
  Cookie,
  ExternalLink,
  RotateCw,
  Send,
  Sparkles,
  XCircle,
} from "lucide-react";
import { useCopyToClipboard } from "../../../hooks/use-copy-to-clipboard";
import { logger } from "../../../lib/logger";
import { openExternalLink } from "../state/openChatLink";
import {
  useRightPanelStore,
  type BrowserTabRecord,
  type NativeBrowserTab,
} from "../state/rightPanelStore";
import { workspaceRefKey } from "../state/scopeRef";
import { openWorkbenchContent } from "../state/workbenchContent";
import {
  displayAddress,
  isLocalDevUrl,
  isSamePage,
  moveSuggestionIndex,
  normalizeAddressInput,
  splitAddress,
  type AddressParts,
} from "./addressBar";
import {
  clearBrowserCookies,
  closeAllBrowserTabs,
  createBrowserTab,
  goBackBrowser,
  goForwardBrowser,
  navigateBrowser,
  readBrowserPageHtml,
  reloadBrowser,
  selectBrowserTab,
  setBrowserMedia,
  type BrowserMediaScheme,
} from "./browserControlApi";
import { browserViewportCopy as copy } from "./browserCopy";
import { buildBrowserFixPrompt, buildBrowserSendPrompt, useOneShotSend } from "./fixWithAi";
import {
  BROWSER_HISTORY_SUGGESTIONS,
  browserHistory,
  filterHistory,
  useBrowserHistory,
  type HistoryEntry,
} from "./history";
import { foldActions, type FoldResult } from "./overflow";
import { latestConsoleError } from "./relayProtocol";
import type { BrowserRelayView } from "./useBrowserRelay";
import { useViewportFit, type ViewportFitView } from "./useViewportFit";
import { VIEWPORT_PRESETS } from "./viewportFit";

/** Approximate width of one icon action (size-6 button + gap). */
export const ACTION_WIDTH = 28;

/** Width reserved for the `⋯` trigger when something folds. */
export const ACTION_OVERFLOW_WIDTH = 28;

/**
 * Name the native tab a `POST /tabs` answer says was just created.
 *
 * The CLI does not report the new tab's stable id, so the answer is the whole
 * live list. Only a tab at the requested address can be the created one: the
 * active same-URL tab wins (the CLI normally focuses it), then any same-URL
 * tab (a duplicate, or the new tab when the CLI left another one focused).
 * An unrelated active tab is never bound - nothing matching means the created
 * tab cannot be named, and the caller keeps the blank placeholder while the
 * live `tabs` sync reconciles.
 */
function createdNativeTab(tabs: readonly NativeBrowserTab[], url: string): NativeBrowserTab | null {
  const sameUrl = tabs.filter((tab) => isSamePage(tab.url, url));
  return sameUrl.find((tab) => tab.active) ?? sameUrl[0] ?? null;
}

/** One action in the folding row; the same descriptor feeds the overflow menu. */
export interface BrowserAction {
  id: BrowserActionId;
  label: string;
  icon: LucideIcon;
  width: number;
  disabled: boolean;
  run: () => void;
}

export type BrowserActionId =
  | "send"
  | "fix"
  | "copy-url"
  | "copy-html"
  | "external"
  | "hard-reload"
  | "clear-cookies"
  | "close-all";

/** Address bar state and handlers. */
export interface BrowserAddressView {
  inputRef: RefObject<HTMLInputElement | null>;
  /** Current input text (the live URL when the user is not editing). */
  value: string;
  placeholder: string;
  focused: boolean;
  /** Last failed address submission; cleared by the next edit or submit. */
  error: string | null;
  /** Host/path split for the display layer; null for a blank tab. */
  parts: AddressParts | null;
  suggestions: readonly HistoryEntry[];
  suggestionIndex: number;
  suggestionsOpen: boolean;
  homeMode: boolean;
  onFocus: () => void;
  onBlur: () => void;
  onChange: (value: string) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  /** Single click selects all; a drag keeps its substring selection. */
  onMouseUp: (event: ReactMouseEvent<HTMLInputElement>) => void;
  /** Navigate to a typed or suggested address. */
  submit: (raw?: string) => void;
  forget: (url: string) => void;
  openHome: () => void;
}

/** Navigation row state and handlers. */
export interface BrowserNavigationView {
  /** A control request is in flight (the reload button becomes Stop). */
  busy: boolean;
  back: () => void;
  forward: () => void;
  reload: (hard?: boolean) => void;
  stop: () => void;
}

/** Device bar state. */
export interface BrowserDeviceView extends ViewportFitView {
  presets: typeof VIEWPORT_PRESETS;
  media: BrowserMediaScheme;
  toggleMedia: () => void;
}

export interface BrowserChromeView {
  address: BrowserAddressView;
  navigation: BrowserNavigationView;
  device: BrowserDeviceView;
  actions: BrowserAction[];
  folded: FoldResult<BrowserAction>;
  actionRowRef: RefObject<HTMLDivElement | null>;
  viewportRef: RefObject<HTMLDivElement | null>;
  /**
   * Page scale as the painted frame reports it, or null before a frame.
   * Read-only: browser zoom cannot be driven from the page input wire.
   */
  zoomPercent: number | null;
}

export interface BrowserChromeOptions {
  tab: BrowserTabRecord;
  scopeRef: WorkspaceRef | null;
  relay: BrowserRelayView;
  live: boolean;
}

export function useBrowserChrome({
  tab,
  scopeRef,
  relay,
  live,
}: BrowserChromeOptions): BrowserChromeView {
  const scopeKey = scopeRef ? workspaceRefKey(scopeRef) : null;
  const pageUrl = relay.pageUrl ?? tab.url;
  const activeNativeTab = relay.tabs.find((native) => native.active);
  const tabTitle = activeNativeTab?.title ?? tab.title ?? "";
  const latestError = latestConsoleError(relay.consoleEntries, relay.generation);

  // -- address bar ----------------------------------------------------------

  const inputRef = useRef<HTMLInputElement | null>(null);
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  /** Last failed address submission; cleared by the next edit or submit. */
  const [addressError, setAddressError] = useState<string | null>(null);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [suggestionIndex, setSuggestionIndex] = useState(-1);
  const [homeMode, setHomeMode] = useState(false);
  const historyEntries = useBrowserHistory(scopeKey);

  const value = draft ?? displayAddress(pageUrl);
  const parts = splitAddress(pageUrl);
  const suggestions = useMemo(() => {
    const entries = homeMode
      ? historyEntries.filter((entry) => isLocalDevUrl(entry.url))
      : filterHistory(historyEntries, draft ?? "", BROWSER_HISTORY_SUGGESTIONS);
    return entries;
  }, [historyEntries, homeMode, draft]);

  const closeSuggestions = useCallback(() => {
    setSuggestionsOpen(false);
    setSuggestionIndex(-1);
    setHomeMode(false);
  }, []);

  // -- navigation -----------------------------------------------------------

  const abortRef = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);

  // A user-driven control action claims the page sync for this tab: the
  // auto-navigate effect below must never "restore" the record's old URL over
  // what the user just asked the page to do.
  const syncedTabRef = useRef<string | null>(null);
  const claimPageSync = useCallback(() => {
    syncedTabRef.current = tab.id;
  }, [tab.id]);

  /** Run one control request, replacing (and aborting) any previous one. */
  const runControl = useCallback(
    async <T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setBusy(true);
      try {
        return await task(controller.signal);
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setBusy(false);
        }
      }
    },
    [],
  );

  const stop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setBusy(false);
    // The REST abort stops waiting; Escape asks the page to stop loading.
    relay.sendPageShortcut("stop");
  }, [relay]);

  const navigate = useCallback(
    async (raw: string): Promise<boolean> => {
      const url = normalizeAddressInput(raw);
      if (!url) return false;
      const scope = scopeRef;
      if (!scope) return false;
      if (scopeKey) browserHistory.record(scopeKey, url);
      setDraft(null);
      setAddressError(null);
      closeSuggestions();
      claimPageSync();
      const blank = !tab.agentBrowserTabRef && tab.url.trim() === "";
      if (blank) {
        // A blank tab has no page of its own: open a NEW native tab at the URL
        // instead of navigating whatever Chromium tab is active, then bind the
        // created native record and drop the placeholder.
        const created = await runControl((signal) => createBrowserTab(scope, url, { signal }));
        const native = created ? createdNativeTab(created, url) : null;
        if (!native) {
          // Keep the blank tab and the typed address: nothing was bound, so
          // the next attempt starts from the same placeholder.
          setDraft(raw);
          setAddressError(copy.addressError);
          return false;
        }
        // The new tab is normally active already; selecting is only needed
        // when the CLI left another tab focused, and its failure is not fatal
        // to the binding (the next live tab list corrects the selection).
        if (!native.active) await selectBrowserTab(scope, native.targetId);
        openWorkbenchContent(scope, { kind: "browser", url, tabRef: native.targetId });
        useRightPanelStore.getState().closeTab(scope, tab.id);
        return true;
      }
      const navigated = await runControl((signal) =>
        navigateBrowser(scope, url, { signal }).then((result) => result !== null),
      );
      if (!navigated) {
        // Keep the typed address so a failed navigation can be retried.
        setDraft(raw);
        setAddressError(copy.addressError);
        return false;
      }
      return true;
    },
    [
      scopeKey,
      scopeRef,
      tab.agentBrowserTabRef,
      tab.id,
      tab.url,
      runControl,
      closeSuggestions,
      claimPageSync,
    ],
  );

  const back = useCallback(() => {
    if (!scopeRef) return;
    claimPageSync();
    void runControl((signal) => goBackBrowser(scopeRef, { signal }));
  }, [scopeRef, runControl, claimPageSync]);

  const forward = useCallback(() => {
    if (!scopeRef) return;
    claimPageSync();
    void runControl((signal) => goForwardBrowser(scopeRef, { signal }));
  }, [scopeRef, runControl, claimPageSync]);

  const reload = useCallback(
    (hard = false) => {
      if (!scopeRef) return;
      claimPageSync();
      void runControl((signal) => reloadBrowser(scopeRef, hard, { signal }));
    },
    [scopeRef, runControl, claimPageSync],
  );

  const openHome = useCallback(() => {
    setHomeMode(true);
    setDraft("");
    setSuggestionsOpen(true);
    setSuggestionIndex(-1);
    inputRef.current?.focus();
  }, []);

  // -- page sync ------------------------------------------------------------

  // The store's tab record and the live page must agree once per shown tab:
  // opening a URL from chat creates the record, but only the browser itself
  // can prove where it is. Wait for the native list (so a tab switch is not
  // mistaken for a navigation) and then reconcile once.
  const shownNativeRef = tab.agentBrowserTabRef;
  const nativeActive = shownNativeRef ? activeNativeTab?.targetId === shownNativeRef : true;
  useEffect(() => {
    if (!live || !scopeRef || !nativeActive) return;
    if (syncedTabRef.current === tab.id) return;
    if (relay.pageUrl === null && relay.phase !== "streaming") return;
    syncedTabRef.current = tab.id;
    if (tab.url && !isSamePage(relay.pageUrl, tab.url)) {
      void navigateBrowser(scopeRef, tab.url);
    }
  }, [live, scopeRef, nativeActive, tab.id, tab.url, relay.pageUrl, relay.phase]);

  // Every page the relay reports becomes this scope's history entry - not
  // only typed addresses - so autocomplete covers pages reached by links.
  useEffect(() => {
    if (!scopeKey || !relay.pageUrl) return;
    browserHistory.record(scopeKey, relay.pageUrl);
  }, [scopeKey, relay.pageUrl]);

  // -- viewport -------------------------------------------------------------

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const device = useViewportFit({ live, tabId: tab.id, scopeRef, viewportRef });

  const [media, setMedia] = useState<BrowserMediaScheme>("light");
  const toggleMedia = useCallback(() => {
    const next: BrowserMediaScheme = media === "light" ? "dark" : "light";
    setMedia(next);
    if (scopeRef) void setBrowserMedia(scopeRef, next);
  }, [media, scopeRef]);

  // -- chat actions ---------------------------------------------------------

  const fix = useOneShotSend(scopeKey);
  const fixKey = latestError ? `error:${latestError.text}` : null;
  const fixPrompt = latestError
    ? buildBrowserFixPrompt({ error: latestError.text, url: pageUrl, tabTitle })
    : null;
  const sendKey = `context:${pageUrl}:${latestError?.text ?? ""}`;
  const sendPrompt = buildBrowserSendPrompt({
    error: latestError?.text ?? "",
    url: pageUrl,
    tabTitle,
  });

  // -- copy -----------------------------------------------------------------

  const { isCopied: urlCopied, copyToClipboard: copyUrl } = useCopyToClipboard();
  const { isCopied: htmlCopied, copyToClipboard: copyHtml } = useCopyToClipboard();
  const copyPageHtml = useCallback(async () => {
    if (!scopeRef) return;
    const page = await readBrowserPageHtml(scopeRef);
    if (!page) {
      logger.warn("right-panel", "browser_page_html_unavailable", {
        scopeKey: scopeKey ?? "none",
      });
      return;
    }
    copyHtml(page.html);
  }, [scopeRef, scopeKey, copyHtml]);

  // -- destructive scope actions -------------------------------------------

  const clearCookies = useCallback(() => {
    if (scopeRef) void clearBrowserCookies(scopeRef);
  }, [scopeRef]);

  const closeAllTabs = useCallback(async () => {
    const scope = scopeRef;
    if (!scope) return;
    await closeAllBrowserTabs(scope);
    const bucket = scopeKey ? useRightPanelStore.getState().scopes[scopeKey] : undefined;
    for (const entry of bucket?.tabs ?? []) {
      if (entry.kind === "browser") useRightPanelStore.getState().closeTab(scope, entry.id);
    }
  }, [scopeRef, scopeKey]);

  // -- actions --------------------------------------------------------------

  const actions = useMemo<BrowserAction[]>(() => {
    const canControl = scopeRef !== null;
    const canSend = fix.send !== undefined && !fix.disabled;
    const list: BrowserAction[] = [
      {
        id: "send",
        label: copy.sendToChat,
        icon: Send,
        width: ACTION_WIDTH,
        disabled: !canSend,
        run: () => {
          fix.send?.(sendPrompt, sendKey);
        },
      },
      {
        id: "fix",
        label: copy.fixWithAi,
        icon: Sparkles,
        width: ACTION_WIDTH,
        disabled: !canSend || fixPrompt === null || fix.sentKey === fixKey,
        run: () => {
          if (fixPrompt !== null) fix.send?.(fixPrompt, fixKey ?? fixPrompt);
        },
      },
      {
        id: "copy-url",
        label: urlCopied ? copy.copied : copy.copyUrl,
        icon: urlCopied ? Check : Copy,
        width: ACTION_WIDTH,
        disabled: pageUrl === "",
        run: () => copyUrl(pageUrl),
      },
      {
        id: "copy-html",
        label: htmlCopied ? copy.copied : copy.copyHtml,
        icon: htmlCopied ? Check : Code2,
        width: ACTION_WIDTH,
        disabled: !canControl,
        run: () => {
          void copyPageHtml();
        },
      },
      {
        id: "external",
        label: copy.openExternal,
        icon: ExternalLink,
        width: ACTION_WIDTH,
        disabled: pageUrl === "",
        run: () => openExternalLink(pageUrl),
      },
      {
        id: "hard-reload",
        label: copy.hardReload,
        icon: RotateCw,
        width: ACTION_WIDTH,
        disabled: !canControl,
        run: () => reload(true),
      },
      {
        id: "clear-cookies",
        label: copy.clearCookies,
        icon: Cookie,
        width: ACTION_WIDTH,
        disabled: !canControl,
        run: clearCookies,
      },
      {
        id: "close-all",
        label: copy.closeAllTabs,
        icon: XCircle,
        width: ACTION_WIDTH,
        disabled: !canControl,
        run: () => {
          void closeAllTabs();
        },
      },
    ];
    return list;
  }, [
    scopeRef,
    fix,
    sendPrompt,
    sendKey,
    fixPrompt,
    fixKey,
    urlCopied,
    htmlCopied,
    pageUrl,
    copyUrl,
    copyPageHtml,
    reload,
    clearCookies,
    closeAllTabs,
  ]);

  // -- action row width -----------------------------------------------------

  const actionRowRef = useRef<HTMLDivElement | null>(null);
  const [actionRowWidth, setActionRowWidth] = useState(0);
  useEffect(() => {
    const element = actionRowRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    setActionRowWidth(element.clientWidth);
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      setActionRowWidth(width ?? element.clientWidth);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const folded = useMemo(
    () => foldActions(actions, actionRowWidth, ACTION_OVERFLOW_WIDTH),
    [actions, actionRowWidth],
  );

  // -- address handlers ----------------------------------------------------

  const onFocus = useCallback(() => {
    setFocused(true);
    setDraft(displayAddress(pageUrl));
    if (!pageUrl) {
      setSuggestionsOpen(true);
      setHomeMode(false);
    }
  }, [pageUrl]);

  const onBlur = useCallback(() => {
    setFocused(false);
    setDraft(null);
    closeSuggestions();
  }, [closeSuggestions]);

  const onChange = useCallback((next: string) => {
    setDraft(next);
    setAddressError(null);
    setHomeMode(false);
    setSuggestionsOpen(true);
    setSuggestionIndex(-1);
  }, []);

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      switch (event.key) {
        case "ArrowDown":
          event.preventDefault();
          setSuggestionsOpen(true);
          setSuggestionIndex((index) => moveSuggestionIndex(index, suggestions.length, 1));
          return;
        case "ArrowUp":
          event.preventDefault();
          setSuggestionsOpen(true);
          setSuggestionIndex((index) => moveSuggestionIndex(index, suggestions.length, -1));
          return;
        case "Enter": {
          event.preventDefault();
          const picked = suggestionIndex >= 0 ? suggestions[suggestionIndex]?.url : undefined;
          void navigate(picked ?? draft ?? "");
          return;
        }
        case "Escape":
          event.preventDefault();
          if (suggestionsOpen) {
            closeSuggestions();
            return;
          }
          setDraft(null);
          event.currentTarget.blur();
          return;
        default:
          return;
      }
    },
    [suggestions, suggestionIndex, draft, navigate, suggestionsOpen, closeSuggestions],
  );

  // A simple click leaves a caret (empty selection) and selects all; a drag
  // leaves a real selection and is kept as the substring the user chose.
  const onMouseUp = useCallback((event: ReactMouseEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    if (input.selectionStart === input.selectionEnd) input.select();
  }, []);

  const forget = useCallback(
    (url: string) => {
      if (scopeKey) browserHistory.forget(scopeKey, url);
    },
    [scopeKey],
  );

  // A blank tab is address entry only: focus the input, never a dead
  // `about:blank` page.
  const blank = !tab.agentBrowserTabRef && tab.url.trim() === "";
  useEffect(() => {
    if (blank) inputRef.current?.focus();
  }, [blank]);

  return {
    address: {
      inputRef,
      value,
      placeholder: copy.addressPlaceholder,
      focused,
      error: addressError,
      parts,
      suggestions,
      suggestionIndex,
      suggestionsOpen,
      homeMode,
      onFocus,
      onBlur,
      onChange,
      onKeyDown,
      onMouseUp,
      submit: (raw?: string) => {
        void navigate(raw ?? draft ?? "");
      },
      forget,
      openHome,
    },
    navigation: { busy, back, forward, reload, stop },
    device: {
      ...device,
      presets: VIEWPORT_PRESETS,
      media,
      toggleMedia,
    },
    actions,
    folded,
    actionRowRef,
    viewportRef,
    zoomPercent: relay.frameMetadata ? Math.round(relay.frameMetadata.pageScaleFactor * 100) : null,
  };
}
