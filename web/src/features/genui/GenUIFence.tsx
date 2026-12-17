/**
 * The GenUI fence block.
 *
 * Owner: `web/src/features/genui/`. Loaded lazily by `streamdownGenUI.tsx`;
 * never imported eagerly by the chat surface.
 *
 * Owns: parsing through `parseSpec`, the last-good spec, progressive rendering
 * through `JSONUIProvider` + `Renderer`, per-frame patch batching, the
 * per-block state LRU (`spec.state` seeded late through `seededPaths`), slim
 * `sessionStorage` draft persistence (`draftStore.ts`, Phase 3), the
 * compact toolbar (UI/Raw, Copy Spec, Reset State), TBAi's own error boundary,
 * the "Building UI..." affordance while streaming, the raw view on parse
 * failure or cap breach, and the reasoning plain-code gate.
 */

import {
  Component,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { useAui, useAuiState } from "@assistant-ui/react";
import { autoFixSpec, getByPath, validateSpec } from "@json-render/core";
import { JSONUIProvider, Renderer } from "@json-render/react";
import { GENUI_ACTION_PARAMS, genUiCatalog, genUiComponentPropNames } from "@shared/genui/catalog";
import {
  GENUI_DOWNLOAD_REVOKE_DELAY_MS,
  GENUI_MAX_DOWNLOAD_BYTES,
  GENUI_MAX_ELEMENTS,
  GENUI_MAX_RENDERED_NODES,
  GENUI_MAX_REPEAT_ITEMS,
  GENUI_MAX_SOURCE_CHARS,
  GENUI_STATE_LRU_SIZE,
} from "@/config/markdown";
import { openExternalUrl } from "@/lib/platform";
import { toast } from "sonner";
import { genUiLinkOpenTarget } from "./urlPolicy";
import { boundCodeFence } from "@/components/assistant-ui/elements/codeFenceBudget";
import { useAvailabilityStore } from "@/features/availability/availabilityStore";
import { resolveThreadConversationId } from "@/lib/thread-conversation-id";
import { logger } from "@/lib/logger";
import { GenUIFallback, registry } from "./registry";
import { GenUIReasoningContext } from "./context";
import { createSpecParser } from "./parseSpec";
import type { GenUIParseState } from "./types";
import { blockStateKey, createGenUIStateCache, createGenUIStateEntry } from "./stateStore";
import { attributeOutcome, isConfirmedSuccess } from "./outcomeAttribution";
import {
  clearAllDrafts,
  clearDraft,
  collectSensitiveBindings,
  draftStorageKey,
  filterSensitivePaths,
  loadDraft,
  saveDraft,
} from "./draftStore";
import { flattenToPointers } from "@json-render/core/store-utils";
import {
  createSubmitResponseHandler,
  validationErrors,
  type GenUISubmitStatus,
} from "./submitResponse";

export interface GenUIFenceProps {
  readonly code: string;
  readonly isIncomplete: boolean;
  /** Block identity from `resolveFenceIdentity`, or null when ambiguous. */
  readonly identity: string | null;
}

const CAPS = { maxChars: GENUI_MAX_SOURCE_CHARS, maxElements: GENUI_MAX_ELEMENTS } as const;

/** How many parser diagnostics the Raw view lists before a remainder count. */
const DIAGNOSTIC_CAP = 10;

/** The catalog component names: the claim rule's "known received type" set. */
const KNOWN_TYPES: ReadonlySet<string> = new Set(Object.keys(genUiComponentPropNames));

/** Structural view of a Zod 4 schema `def` (never `instanceof`: a second zod copy must not break it). */
interface ZodDefLike {
  readonly type?: unknown;
  readonly innerType?: unknown;
  readonly entries?: unknown;
}

/**
 * The enum values under `optional(nullable(enum(...)))`, unwrapped through
 * `def.innerType` (zod 4.6.7): the `downloadFile` MIME types the catalog
 * schema allows, derived so the handler cannot drift from the schema with a
 * second literal list. An unrecognized shape yields no values (every
 * non-null MIME then warns and falls back to plain text). Exported for the
 * unit guard that pins it against the real catalog schema, so a future zod
 * shape change cannot silently fall back to no values.
 */
export function enumValuesOf(schema: unknown): readonly string[] {
  let current: unknown = schema;
  for (let depth = 0; depth < 4; depth += 1) {
    if (current === null || typeof current !== "object") return [];
    const def = (current as { readonly def?: ZodDefLike }).def;
    if (def?.type === "enum") {
      const entries = def.entries;
      if (entries === null || typeof entries !== "object") return [];
      return Object.values(entries).filter((value): value is string => typeof value === "string");
    }
    if (def?.type !== "optional" && def?.type !== "nullable") return [];
    current = def.innerType;
  }
  return [];
}

const downloadFileShape = (
  GENUI_ACTION_PARAMS.downloadFile as { readonly shape?: Record<string, unknown> }
).shape;

/** MIME types `downloadFile` may declare, from the catalog schema itself. */
const DOWNLOAD_MIME_TYPES: readonly string[] = enumValuesOf(downloadFileShape?.mimeType);

/** Process-wide bounded per-block state. UI state only, never persisted. */
const stateCache = createGenUIStateCache(GENUI_STATE_LRU_SIZE);

/**
 * @internal Test-only: drops every cached block store (process-wide LRU) AND
 * every stored draft - a fresh simulated browser session, so one test's
 * draft can never restore into another test's form.
 */
export function __resetGenUIStateForTests(): void {
  stateCache.clearAll();
  clearAllDrafts();
}

/** @internal Test-only: the LRU keys, for render-purity assertions. */
export function __genUIStateKeysForTests(): readonly string[] {
  return stateCache.keys;
}

/** At most one render per animation frame; the final value always lands. */
function useFrameThrottled(value: string, flush = false): string {
  const [shown, setShown] = useState(value);
  const latest = useRef(value);
  // Synced after commit, never during render (React purity): the rAF callback
  // and the click handler run after the layout effect anyway.
  useLayoutEffect(() => {
    latest.current = value;
  }, [value]);
  const frame = useRef<number | null>(null);
  useEffect(() => {
    if (value === shown || frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      setShown(latest.current);
    });
  }, [value, shown]);
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );
  // Completion: the final source must not wait for a frame.
  useEffect(() => {
    if (!flush || shown === value) return;
    setShown(value);
  }, [flush, shown, value]);
  return shown;
}

import { pruneEmptyShells } from "./pruneShells";
import { stripDanglingChildren } from "./stripDanglingChildren";
import { confineSubmitBindings } from "./confineSubmitBindings";
import { applyRepeatBudget } from "./repeatBudget";
import { shouldRunSettlePass } from "./settleDecision";
import { SubmittedContext } from "./submittedContext";
import { standardDirectives } from "@json-render/directives";
import { hostIdFor, useGenUIHostId } from "./hostIdentity";

interface BoundaryProps {
  readonly source: string;
  readonly children: ReactNode;
}

/** TBAi's own boundary: the library's is quiet and per element. */
class GenUIErrorBoundary extends Component<BoundaryProps, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    logger.error("chat", "genui_render_failed", {
      errorType: error.name,
      componentStack: info.componentStack?.slice(0, 500) ?? "",
    });
  }

  componentDidUpdate(previous: BoundaryProps): void {
    // A repaired spec (new raw source) gets a fresh chance.
    if (this.state.error !== null && previous.source !== this.props.source) {
      this.setState({ error: null });
    }
  }

  render(): ReactNode {
    if (this.state.error !== null) {
      return (
        <div
          data-genui-error
          className="border-destructive/40 text-destructive rounded-md border p-3 text-xs"
        >
          Generated UI failed to render: {this.state.error.message}
        </div>
      );
    }
    return this.props.children;
  }
}

export function GenUIFence({ code, isIncomplete, identity }: GenUIFenceProps) {
  const inReasoning = useContext(GenUIReasoningContext);
  const throttledCode = useFrameThrottled(code, !isIncomplete);
  /**
   * The parser owns mutable compiler state, so it lives in a ref and runs in a
   * layout effect - never in render (a discarded render must not advance it).
   */
  // Lazy initializer: created once for this mount, never during a re-render.
  const [parser] = useState(() => createSpecParser({ caps: CAPS, knownTypes: KNOWN_TYPES }));
  const [parsed, setParsed] = useState<GenUIParseState>({ status: "empty" });
  useLayoutEffect(() => {
    setParsed(parser.push(throttledCode));
  }, [parser, throttledCode]);
  const spec =
    parsed.status === "ready" ? parsed.spec : parsed.status === "invalid" ? parsed.lastGood : null;
  // Bounded BEFORE the first render: `repeat` mounts every item of its array.
  const budgeted = useMemo(
    () =>
      spec === null
        ? null
        : applyRepeatBudget(spec, GENUI_MAX_REPEAT_ITEMS, GENUI_MAX_RENDERED_NODES),
    [spec],
  );
  // Confinement runs BEFORE rendering: `submitResponse` may only survive on a
  // Button's press, so a watcher or change binding can never send a message.
  const confined = useMemo(
    () => (budgeted?.spec === undefined ? null : confineSubmitBindings(budgeted.spec)),
    [budgeted],
  );
  const renderSpec = confined?.spec ?? budgeted?.spec ?? spec;
  /**
   * The spec handed to the renderer. While streaming, empty shells are
   * pruned; once settled, dangling child ids are stripped (a parent can
   * stream before its children, so that is never done mid-stream).
   */
  const displaySpec = useMemo(() => {
    const base = renderSpec ?? spec;
    if (base === null) return null;
    return isIncomplete ? pruneEmptyShells(base) : stripDanglingChildren(base);
  }, [renderSpec, spec, isIncomplete]);

  // The fence identity is only unique within a message, and the LRU is
  // process-wide: namespace it with host, conversation and message. The host id
  // is stable for one provider instance (so a virtualized remount restores
  // state) and differs between hosts (so two panes never share it).
  const aui = useAui();
  // One id per runtime host: context first, then the (remount-unstable) fallback.
  const hostId = useGenUIHostId() ?? hostIdFor(aui);
  const conversationId = resolveThreadConversationId(useAuiState((s) => s.threadListItem));
  const messageId = useAuiState((s) => s.message.id);
  const stateKey =
    identity === null
      ? null
      : messageId
        ? blockStateKey(hostId, conversationId ?? "", messageId, identity)
        : identity;
  // Draft persistence (Phase 3): the key omits the host on purpose, so two
  // panes on one conversation share a draft. Null when any identity part is
  // missing - then the form simply keeps no draft.
  const draftKey = draftStorageKey(conversationId, messageId, identity);

  const [view, setView] = useState<"ui" | "raw">("ui");
  const [resetKey, setResetKey] = useState(0);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  /** The one "Copied" window timer: restarted on re-click, cleared on unmount. */
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** A cap applied to the LIVE store after mount (pushState growth). */
  const [liveRepeatNote, setLiveRepeatNote] = useState<string | null>(null);
  const [settleWarnings, setSettleWarnings] = useState<readonly string[]>([]);
  /** The last source the settle pass ran for (it must not run per delta). */
  const settledSource = useRef<string | null>(null);

  const bounded = useMemo(() => boundCodeFence(code), [code]);
  const capped =
    parsed.status === "invalid" &&
    parsed.errors.some(
      (error) => error.code === "oversized-source" || error.code === "too-many-elements",
    );
  // Only a block that can actually mount the provider may own a store entry:
  // reasoning, Raw and capped fences render no UI.
  const rendersProvider =
    identity !== null && spec !== null && view === "ui" && !capped && !inReasoning;

  // LRU lifecycle: an entry must survive a virtualized remount (the message is
  // still in the thread) but must die with its message. Checked after unmount
  // against the live runtime, so scroll-away and removal are told apart.
  useEffect(() => {
    if (messageId === "") return;
    return () => {
      queueMicrotask(() => {
        try {
          const stillThere = aui.thread
            .getState()
            .messages.some((message) => message.id === messageId);
          if (!stillThere) {
            stateCache.clearMessage(hostId, messageId);
            // The message is gone, so its draft has nothing to restore into.
            if (draftKey !== null) clearDraft(draftKey);
          }
        } catch {
          // The runtime was disposed (page teardown): nothing to clear for.
        }
      });
    };
  }, [aui, messageId, hostId, draftKey]);

  // Render is pure: it only READS the cache. A miss creates a per-mount local
  // store that the commit effect adopts into the LRU - so StrictMode or an
  // aborted render can never mutate (reorder or evict) the shared cache.
  const localEntry = useMemo(
    () => (stateKey === null ? null : createGenUIStateEntry()),
    [stateKey],
  );
  const cachedEntry = stateKey === null ? undefined : stateCache.peek(stateKey);
  const storeEntry = cachedEntry ?? localEntry;

  // Declared BEFORE the seed effect on purpose: seeding must write to the
  // entry this block actually renders, which only exists in the cache after
  // the adopt below.
  useEffect(() => {
    if (!rendersProvider || stateKey === null || localEntry === null) return;
    // Commit: the mounted block joins the LRU and is HELD for its lifetime -
    // other blocks churning the cache can no longer evict it.
    stateCache.adopt(stateKey, localEntry);
    stateCache.hold(stateKey);
    stateCache.sweep();
    return () => stateCache.release(stateKey);
  }, [rendersProvider, stateKey, localEntry]);

  // Draft restore (Phase 3): runs BEFORE the seed effect, and restored paths
  // land as user edits (the store subscription marks unknown paths edited),
  // so spec defaults can never overwrite them. Once per draft key: a later
  // spec patch must not re-apply a stale draft over fresh typing.
  const restoredDraftKey = useRef<string | null>(null);
  useEffect(() => {
    if (!rendersProvider || draftKey === null || storeEntry === null) return;
    if (restoredDraftKey.current === draftKey) return;
    restoredDraftKey.current = draftKey;
    const draft = loadDraft(draftKey, Date.now());
    if (draft === null) return;
    const bindings = collectSensitiveBindings(spec);
    const sensitiveSafe = filterSensitivePaths(draft.values, bindings);
    // Purge sensitive entries from storage itself: a draft written before
    // this filter existed must not linger (filtered-but-present) forever.
    if (Object.keys(sensitiveSafe).length !== Object.keys(draft.values).length) {
      if (Object.keys(sensitiveSafe).length === 0) clearDraft(draftKey);
      else saveDraft(draftKey, sensitiveSafe, Date.now());
    }
    const safe = sensitiveSafe;
    // Identity can resolve AFTER the user started typing (late thread-list
    // resolution): never overwrite paths already edited in this mount, in
    // either direction (an edited ancestor covers a drafted descendant).
    for (const path of Object.keys(safe)) {
      const overlapsEdited = [...storeEntry.editedPaths].some(
        (edited) =>
          path === edited || path.startsWith(`${edited}/`) || edited.startsWith(`${path}/`),
      );
      if (overlapsEdited) delete safe[path];
    }
    if (Object.keys(safe).length > 0) storeEntry.store.update(safe);
  }, [rendersProvider, draftKey, storeEntry, spec]);

  // Draft save: edited paths only (seeded defaults are not the user's words),
  // sensitive paths excluded, size-capped in `saveDraft`. A drop is visible
  // (the note below) and logged once per distinct message, never per keystroke.
  const [draftNote, setDraftNote] = useState<string | null>(null);
  const draftNoteRef = useRef<string | null>(null);
  // A note describes one block's draft; it must not outlive a key change.
  const lastDraftKey = useRef(draftKey);
  useEffect(() => {
    if (lastDraftKey.current !== draftKey) {
      lastDraftKey.current = draftKey;
      draftNoteRef.current = null;
      setDraftNote(null);
    }
  }, [draftKey]);
  useEffect(() => {
    if (!rendersProvider || draftKey === null || storeEntry === null) return;
    const persist = (): void => {
      // A submitted block must never re-save its draft: after a confirmed
      // success cleared it, a remount or any later store write would
      // resurrect values into an already-answered form. (A failed send
      // resets `submitted`, and the next edit saves again.)
      if (storeEntry.submitted) return;
      const flat = flattenToPointers(storeEntry.store.getSnapshot() as Record<string, unknown>);
      const edited: Record<string, unknown> = {};
      for (const path of storeEntry.editedPaths) {
        if (path in flat) edited[path] = flat[path];
      }
      const safe = filterSensitivePaths(edited, collectSensitiveBindings(spec));
      // Empty means "nothing to save", NOT "delete": a second pane on the
      // same conversation (same key by design) re-running this effect with
      // no edits of its own must not erase the first pane's draft. Drafts
      // are cleared only by the explicit events (success, reset, removal).
      if (Object.keys(safe).length === 0) return;
      const result = saveDraft(draftKey, safe, Date.now());
      if (result.ok) {
        if (draftNoteRef.current !== null) {
          draftNoteRef.current = null;
          setDraftNote(null);
        }
      } else {
        const message =
          result.reason === "too-large"
            ? "Draft too large to keep on this device."
            : "Drafts are not available in this browser session.";
        if (draftNoteRef.current !== message) {
          draftNoteRef.current = message;
          setDraftNote(message);
          logger.warn("genui", "genui.draft_dropped", { reason: result.reason });
        }
      }
    };
    persist();
    return storeEntry.store.subscribe(persist);
  }, [rendersProvider, draftKey, storeEntry, spec]);

  // Late /state paths merge into this block's store; seeded or edited paths
  // never move again.
  useEffect(() => {
    if (!rendersProvider || stateKey === null || spec?.state === undefined) return;
    stateCache.seed(stateKey, renderSpec?.state);
  }, [rendersProvider, stateKey, spec?.state, renderSpec?.state]);

  // Non-blocking settle pass: warnings only, never a render block. Runs once
  // per settled source - not on a running->complete ref transition, because
  // Streamdown may REMOUNT the fence when it completes; the source identity is
  // what makes it run exactly once either way. Warnings describe ONE source,
  // so a new source clears them until its own pass runs.
  useEffect(() => {
    // The decision is pure and unit-tested (`settleDecision.ts`): only the
    // source that is actually rendered may be validated, and only once.
    const run = shouldRunSettlePass({
      throttledSource: throttledCode,
      source: code,
      isIncomplete,
      lastSettledSource: settledSource.current,
    });
    if (!run) {
      if (isIncomplete || spec === null) {
        setSettleWarnings((current) => (current.length === 0 ? current : []));
      }
      return;
    }
    if (spec === null) return;
    settledSource.current = code;
    const fixed = autoFixSpec(spec, { lossy: false });
    const structural = validateSpec(fixed.spec);
    // The directives must be declared here too, or a valid $math/$format
    // prop fails settle validation with a false error.
    const catalog = genUiCatalog.validate(fixed.spec, { directives: standardDirectives });
    setSettleWarnings([
      ...fixed.fixes,
      ...structural.issues.map((issue) => `${issue.severity}: ${issue.message}`),
      ...(catalog.success
        ? []
        : [catalog.error?.message.slice(0, 400) ?? "Catalog validation failed"]),
    ]);
  }, [isIncomplete, code, throttledCode, spec]);

  // The form-to-chat bridge: ONE app-owned action, bound to THIS host.
  const [submitStatus, setSubmitStatus] = useState<GenUISubmitStatus>({ kind: "idle" });
  /**
   * The turn an append started, attributed by message, not by a global flag.
   *
   * `append()` is void, so the thread's own error state is the only transport
   * signal - the same source the composer's recovery reads. Recording the
   * appended user message (and the count at send) is what keeps a later,
   * unrelated error from flipping this form, and keeps a pre-existing error
   * from being blamed on the new submit.
   */
  const awaitingOutcome = useRef<{
    userMessageId: string | null;
    messageCountAtSend: number;
    at: number;
  } | null>(null);
  const threadRunning = useAuiState((s) => s.thread.isRunning);
  const threadMessages = useAuiState((s) => s.thread.messages);
  // A remount (virtualized scroll-back) reads back the pending record the LRU
  // kept, so a failure that happened while unmounted is still attributable.
  useLayoutEffect(() => {
    if (awaitingOutcome.current !== null) return;
    const persisted = storeEntry?.pendingOutcome ?? null;
    if (persisted !== null) awaitingOutcome.current = persisted;
  }, [storeEntry]);
  useEffect(() => {
    // Pure decision in `outcomeAttribution.ts` (unit-tested); this effect
    // only maps it to side effects.
    const record = awaitingOutcome.current;
    const outcome = attributeOutcome(record, threadMessages, threadRunning);
    if (outcome === "pending") return;
    // Only a COMPLETED reply may clear the draft: "cleared" also covers
    // cancelled/length endings, and a failure must keep the user's words.
    const succeeded = isConfirmedSuccess(record, threadMessages, threadRunning);
    awaitingOutcome.current = null;
    if (storeEntry) storeEntry.pendingOutcome = null;
    if (succeeded) {
      if (storeEntry) storeEntry.confirmed = true;
      if (draftKey !== null) clearDraft(draftKey);
      // The receipt reads `confirmed` from the entry and nothing else
      // re-renders on success - publish the confirmation as a status update.
      setSubmitStatus({ kind: "sent" });
    }
    if (outcome === "failed") {
      if (storeEntry) storeEntry.submitted = false;
      setSubmitStatus({ kind: "error", message: "The send failed. Retry when ready." });
    } else if (!succeeded) {
      // Cancelled/length: the turn ended without an answer. Unlock the form
      // (the draft is retained) so the user can edit and resend - Reset
      // State must not be the only escape from a stopped turn.
      if (storeEntry) storeEntry.submitted = false;
      setSubmitStatus({ kind: "idle" });
    }
  }, [threadRunning, threadMessages, storeEntry, draftKey]);
  /** Latest spec for the handler (ActionProvider keeps the first handler). */
  const submitSpec = useRef(spec);
  useLayoutEffect(() => {
    submitSpec.current = spec;
  }, [spec]);
  const handlers = useMemo(
    () => ({
      submitResponse: async (params: Record<string, unknown> | undefined) => {
        // Idempotency is BLOCK-scoped: the LRU entry survives a fence remount
        // (and Reset State drops it deliberately, allowing a fresh submit).
        if (storeEntry?.submitted) return;
        // Gates are read LIVE here, never from a render-captured ref: an event
        // that changed the runtime (or availability) before React re-rendered
        // must still be honoured by the click that follows it.
        const thread = aui.thread.getState();
        await createSubmitResponseHandler({
          aui,
          isRunning: thread.isRunning,
          isSendDisabled: thread.isSendDisabled,
          isOffline: useAvailabilityStore.getState().status === "offline",
          // Validation runs INSIDE the handler, after its runtime gates.
          validate: () => {
            const currentSpec = submitSpec.current;
            if (currentSpec === null) return [];
            return validationErrors(currentSpec, storeEntry?.store.getSnapshot() ?? {});
          },
          onStatus: (status) => {
            if (status.kind === "sent") {
              const messagesNow = aui.thread.getState().messages;
              const record = {
                // The just-appended user message is the last one right now.
                userMessageId: messagesNow.at(-1)?.role === "user" ? messagesNow.at(-1)!.id : null,
                messageCountAtSend: messagesNow.length,
                at: Date.now(),
              };
              awaitingOutcome.current = record;
              if (storeEntry) {
                storeEntry.submitted = true;
                // Persisted with the block so a remount can still finish the story.
                storeEntry.pendingOutcome = record;
                // The receipt text survives a virtualized remount too.
                storeEntry.submittedSummary = status.summary ?? null;
              }
            }
            setSubmitStatus(status);
          },
        })(params);
      },
      // Local actions: confined to a Button press by `confineSubmitBindings`,
      // so each handler only has to do its job safely.
      copyToClipboard: async (params: Record<string, unknown> | undefined) => {
        const text = typeof params?.text === "string" ? params.text : "";
        if (text === "") {
          toast.error("Nothing to copy");
          return;
        }
        const label = typeof params?.label === "string" ? params.label : "Copied to clipboard";
        // Branch on the API FIRST: `await undefined` would report success
        // when there is no clipboard at all.
        const clipboard = navigator.clipboard;
        if (clipboard === undefined) {
          toast.error("The clipboard is not available");
          return;
        }
        try {
          await clipboard.writeText(text);
          toast.success(label);
        } catch {
          toast.error("Could not copy to the clipboard");
        }
      },
      openUrl: async (params: Record<string, unknown> | undefined) => {
        const url = typeof params?.url === "string" ? params.url : "";
        const target = genUiLinkOpenTarget(url);
        if (target === null) {
          toast.error("That link is not allowed");
          return;
        }
        try {
          await openExternalUrl(target);
        } catch {
          toast.error("Could not open the link");
        }
      },
      showToast: async (params: Record<string, unknown> | undefined) => {
        const message = typeof params?.message === "string" ? params.message : "";
        if (message === "") {
          toast("The generated UI asked for an empty notification");
          return;
        }
        const variant = params?.variant;
        if (variant === "success") toast.success(message);
        else if (variant === "error") toast.error(message);
        else if (variant === "warning") toast.warning(message);
        else toast(message);
      },
      downloadFile: async (params: Record<string, unknown> | undefined) => {
        const rawName = typeof params?.filename === "string" ? params.filename.trim() : "";
        // A download name is not a path: separators and control characters
        // would be interpreted by the OS.
        const safe = [...rawName]
          .map((char) => ((char.codePointAt(0) ?? 0) < 0x20 ? "_" : char))
          .join("")
          .replace(/[\\/:*?"<>|]/g, "_");
        // "." and ".." survive sanitizing but are directories, not filenames.
        const filename = safe === "" || safe === "." || safe === ".." ? "download.txt" : safe;
        if (typeof params?.content !== "string") {
          toast.error("That download has no text content");
          return;
        }
        const content = params.content;
        const declaredMime = params?.mimeType;
        const isSupportedMime =
          typeof declaredMime === "string" && DOWNLOAD_MIME_TYPES.includes(declaredMime);
        const mime = isSupportedMime ? declaredMime : "text/plain";
        if (new TextEncoder().encode(content).length > GENUI_MAX_DOWNLOAD_BYTES) {
          toast.error("That file is too large to download");
          return;
        }
        // Only a download that proceeds warns: an oversized payload already
        // failed above, and a missing/null MIME is the plain-text default.
        if (declaredMime !== null && declaredMime !== undefined && !isSupportedMime) {
          toast.warning("That file type is not supported; it was downloaded as plain text");
        }
        // An in-page blob download; WebView2 may suppress it (packaged-app
        // check is a plan item) - there is no Tauri save helper in this repo.
        const url = URL.createObjectURL(new Blob([content], { type: mime }));
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        // Attached before the click (some engines ignore detached anchors),
        // removed right after; the URL outlives the handoff (see the delay
        // constant) instead of being revoked on the next tick.
        document.body.appendChild(anchor);
        try {
          anchor.click();
        } finally {
          anchor.remove();
        }
        setTimeout(() => URL.revokeObjectURL(url), GENUI_DOWNLOAD_REVOKE_DELAY_MS);
      },
    }),
    [aui, storeEntry],
  );
  // A remount after a successful submit still says so.
  const shownSubmitStatus: GenUISubmitStatus =
    submitStatus.kind !== "idle"
      ? submitStatus
      : (storeEntry?.submitted ?? false)
        ? { kind: "sent" }
        : { kind: "idle" };

  useEffect(
    () => () => {
      if (copyTimer.current !== null) clearTimeout(copyTimer.current);
    },
    [],
  );

  // `pushState` can grow a repeated array after mount: re-apply the budget to
  // the live store (the plan accepts losing rows; Raw keeps the source). The
  // aggregate budget runs too, so nested/sibling growth cannot exceed it.
  useEffect(() => {
    if (storeEntry === null || spec === null) return;
    const enforce = (): void => {
      const live = {
        ...spec,
        state: storeEntry.store.getSnapshot() as Record<string, unknown>,
      };
      const { spec: budgeted, notes } = applyRepeatBudget(
        live,
        GENUI_MAX_REPEAT_ITEMS,
        GENUI_MAX_RENDERED_NODES,
      );
      const budgetedState = budgeted.state as Record<string, unknown> | undefined;
      if (budgetedState === undefined) return;
      for (const note of notes) {
        const next = getByPath(budgetedState, note.path);
        if (Array.isArray(next)) storeEntry.store.set(note.path, next);
      }
      if (notes.length > 0) setLiveRepeatNote(notes.map((note) => note.message).join(" · "));
    };
    enforce();
    return storeEntry.store.subscribe(enforce);
  }, [storeEntry, spec]);

  const copySpec = (): void => {
    // BOTH failure branches are handled: no clipboard at all (the optional
    // chain short-circuits to undefined, so a .catch alone would never run)
    // and a rejected write. Never an unhandled rejection.
    const write = navigator.clipboard?.writeText(code);
    if (write === undefined) {
      setCopyState("failed");
    } else {
      write.then(
        () => setCopyState("copied"),
        () => setCopyState("failed"),
      );
    }
    // One OWNED timer: a re-click restarts the window instead of being cleared
    // by the previous timer, and unmount cancels it.
    if (copyTimer.current !== null) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => {
      copyTimer.current = null;
      setCopyState("idle");
    }, 2000);
  };

  const resetState = (): void => {
    // An explicit reset discards the draft with the state it came from.
    if (draftKey !== null) clearDraft(draftKey);
    draftNoteRef.current = null;
    setDraftNote(null);
    if (stateKey !== null) {
      stateCache.clear(stateKey);
      // A FRESH entry, adopted immediately: the per-mount local entry in this
      // render is stale after the clear, and with no spec.state the seed
      // effect would never replace it. Seeded from the declared defaults.
      const fresh = createGenUIStateEntry();
      stateCache.adopt(stateKey, fresh);
      if (renderSpec?.state !== undefined) stateCache.seed(stateKey, renderSpec.state);
    }
    // The previous submit's outcome no longer describes this block, and an
    // older turn's later failure must not overwrite the reset form.
    awaitingOutcome.current = null;
    setSubmitStatus({ kind: "idle" });
    setLiveRepeatNote(null);
    setResetKey((value) => value + 1);
  };

  if (inReasoning) {
    // A spec fence inside a reasoning panel is plain code, never an
    // interactive card.
    return (
      <pre data-genui-reasoning-code className="overflow-x-auto text-xs">
        {bounded.code}
      </pre>
    );
  }

  const rawView = (
    <div data-genui-raw className="border-border/50 rounded-b-lg border p-2">
      <pre className="overflow-x-auto text-xs">{bounded.code}</pre>
      {bounded.truncated ? (
        <p className="text-muted-foreground mt-1 text-2xs">
          Bounded preview; Copy Spec keeps the whole fence.
        </p>
      ) : null}
      {parsed.status === "invalid" ? (
        <ul className="text-destructive mt-2 list-disc ps-4 text-2xs">
          {parsed.errors.map((error) => (
            <li key={error.message}>{error.message}</li>
          ))}
        </ul>
      ) : null}
      {parsed.status === "ready" &&
      (parsed.warnings.length > 0 || parsed.unused.length > 0 || parsed.dropped > 0) ? (
        <ul
          data-genui-parser-diagnostics
          className="text-muted-foreground mt-2 list-disc ps-4 text-2xs"
        >
          {parsed.warnings.slice(0, DIAGNOSTIC_CAP).map((warning) => (
            <li key={warning.message}>{warning.message}</li>
          ))}
          {parsed.warnings.length > DIAGNOSTIC_CAP ? (
            <li>+{parsed.warnings.length - DIAGNOSTIC_CAP} more warnings</li>
          ) : null}
          {parsed.unused.length > 0 ? (
            <li>
              unused elements: {parsed.unused.slice(0, DIAGNOSTIC_CAP).join(", ")}
              {parsed.unused.length > DIAGNOSTIC_CAP
                ? ` +${parsed.unused.length - DIAGNOSTIC_CAP} more`
                : ""}
            </li>
          ) : null}
          {parsed.dropped > 0 ? <li>{parsed.dropped} patch line(s) dropped</li> : null}
        </ul>
      ) : null}
      {settleWarnings.length > 0 ? (
        <ul
          data-genui-settle-warnings
          className="text-muted-foreground mt-2 list-disc ps-4 text-2xs"
        >
          {settleWarnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}
      {confined !== null && confined.warnings.length > 0 ? (
        <ul
          data-genui-submit-warnings
          className="text-muted-foreground mt-2 list-disc ps-4 text-2xs"
        >
          {confined.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );

  if (identity === null) {
    // The same fence text appears twice: raw code beats sharing state.
    return <div className="min-w-0">{rawView}</div>;
  }

  const toolbar = (
    <div className="border-border/50 bg-muted/30 text-muted-foreground flex items-center justify-between gap-2 rounded-t-lg border border-b-0 px-3 py-1 text-2xs">
      <span className="font-mono lowercase">genui</span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-pressed={view === "ui"}
          onClick={() => setView(view === "ui" ? "raw" : "ui")}
        >
          {view === "ui" ? "Raw" : "UI"}
        </button>
        <button
          type="button"
          onClick={copySpec}
          data-genui-copy-state={copyState}
          className={copyState === "failed" ? "text-destructive" : undefined}
        >
          {copyState === "copied" ? "Copied" : copyState === "failed" ? "Copy failed" : "Copy Spec"}
        </button>
        <button type="button" onClick={resetState}>
          Reset State
        </button>
      </div>
    </div>
  );

  const canRenderUi = view === "ui" && spec !== null && storeEntry !== null && !capped;

  return (
    <div className="genui-surface @container min-w-0" data-genui-surface>
      {toolbar}
      {canRenderUi ? (
        <div className="border-border/50 min-w-0 rounded-b-lg border p-3">
          {confined !== null && confined.warnings.length > 0 ? (
            <div data-genui-submit-notice role="alert" className="text-destructive mb-2 text-2xs">
              <p>Blocked actions that could run without a button press:</p>
              <ul className="list-disc ps-4">
                {confined.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <GenUIErrorBoundary source={code}>
            <SubmittedContext.Provider
              value={{
                submitted: storeEntry.submitted,
              }}
            >
              <JSONUIProvider
                key={`${identity}:${resetKey}`}
                store={storeEntry.store}
                registry={registry}
                handlers={handlers}
                directives={standardDirectives}
              >
                <Renderer
                  spec={displaySpec}
                  registry={registry}
                  loading={isIncomplete}
                  fallback={GenUIFallback}
                />
              </JSONUIProvider>
            </SubmittedContext.Provider>
          </GenUIErrorBoundary>
          {liveRepeatNote ? (
            <p
              data-genui-repeat-note
              data-genui-repeat-live
              className="text-muted-foreground mt-1 text-2xs"
            >
              {liveRepeatNote}
            </p>
          ) : null}
          {budgeted?.notes.map((note) => (
            <p
              key={note.path}
              data-genui-repeat-note
              className="text-muted-foreground mt-1 text-2xs"
            >
              {note.message}
            </p>
          ))}
          {/* Once confirmed, the receipt below replaces this line - showing
              both stacked ("Added to conversation" + "Submitted: ...") is
              the same fact twice. */}
          {shownSubmitStatus.kind !== "idle" && !storeEntry.confirmed ? (
            <p
              data-genui-submit-status={shownSubmitStatus.kind}
              className={
                shownSubmitStatus.kind === "sent"
                  ? "text-muted-foreground mt-2 text-2xs"
                  : "text-destructive mt-2 text-2xs"
              }
            >
              {shownSubmitStatus.kind === "sent"
                ? "Added to conversation"
                : shownSubmitStatus.kind === "blocked"
                  ? shownSubmitStatus.reason
                  : shownSubmitStatus.kind === "error"
                    ? shownSubmitStatus.message
                    : null}
            </p>
          ) : null}
          {storeEntry.confirmed ? (
            <p
              data-genui-receipt
              className="text-muted-foreground mt-1 text-2xs whitespace-pre-line"
            >
              Submitted{storeEntry.submittedSummary ? `: ${storeEntry.submittedSummary}` : ""}
            </p>
          ) : null}
          {draftNote ? (
            <p data-genui-draft-note className="text-muted-foreground mt-1 text-2xs">
              {draftNote}
            </p>
          ) : null}
        </div>
      ) : (
        rawView
      )}
      {isIncomplete ? (
        <p aria-busy className="text-muted-foreground px-1 py-0.5 text-2xs">
          Building UI...
        </p>
      ) : null}
    </div>
  );
}
