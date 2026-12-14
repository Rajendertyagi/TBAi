"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AuiIf,
  ComposerPrimitive,
  unstable_useComposerInput,
  unstable_useSlashCommandAdapter,
  useAui,
  useAuiState,
} from "@assistant-ui/react";
import { cn } from "@/lib/utils";
import { ArrowUp, File, Image, Mic, Paperclip, Square } from "lucide-react";
import { composerConfig } from "../config/composer";
import { genUiGuidanceFor, useGenUiToggleStore } from "../features/chat/state/genUiToggle";
import { genUiControlsVisible } from "./composerGenUiGate";
import { logger } from "../lib/logger";
import { useSettingsStore } from "@/features/providers/state/providersStore";
import { useWelcomeEngineStore } from "../features/chat/state/welcomeEngine";
import { useChatTabsStore } from "../features/chat/state/chatTabs";
import { captureDraftSnapshot, materializeDraft } from "../features/chat/state/materializeDraft";
import { setPendingFirstMessage } from "../features/chat/state/pendingFirstMessage";
import { useStreamRecoveryStore } from "../features/chat/state/streamRecovery";
import { useAvailabilityStore } from "../features/availability/availabilityStore";
import {
  clearComposerDraft,
  readComposerDraft,
  writeComposerDraft,
} from "../features/chat/state/composerDraft";
import { useMcpStore } from "../features/mcp/state/mcpStore";
import { TooltipIconButton } from "./assistant-ui/elements/tooltip-icon-button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./ui/tooltip";
import { ComposerContextMenu } from "./chat/ComposerContextMenu";
import { cancelActiveRun } from "../features/chat/state/deleteConversation";
import {
  buildDividerPart,
  DIRECT_COMPACT_COMMAND,
  parseDirectCompactCommand,
  runDirectCompact,
  type DirectCompactCommandMatch,
} from "../features/chat/compactCommand";
import { buildDirectCompactEntries } from "../features/chat/directCompactEntries";
import { useKeyboardClaimed } from "../lib/focus";
import { useDesktopLayout } from "../features/desktop/state/desktopLayout";
import { useOpenCodeComposerState } from "../features/opencode/useOpenCodeComposerState";
import { OpenCodeChipsAndRing } from "../features/opencode/OpenCodeChipsAndRing";
import { DirectContextRing } from "./context-ring";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "./ui/dropdown-menu";
import { ModelChip, ThinkingChip } from "./composer/DirectChips";
import { ComposerAlerts } from "./composer/ComposerAlerts";

/**
 * Visible ON state for the GenUI toggle.
 *
 * ON injects the ~25.5 KB (~6.5-7k token) catalog guidance into EVERY Direct
 * turn, so the active state must be visible in the composer bar - and one
 * click turns it off without reopening the paperclip menu.
 */
/** Exported for the DOM suite: the visible ON state of the GenUI toggle. */
export function GenUiChip({ conversationId }: { conversationId: string | null }) {
  const enabled = useGenUiToggleStore((state) =>
    genUiGuidanceFor(state.byConversation, conversationId),
  );
  const toggle = useGenUiToggleStore((state) => state.toggle);
  if (!enabled) return null;
  return (
    <button
      type="button"
      onClick={() => toggle(conversationId)}
      aria-pressed={true}
      data-genui-chip=""
      title="Adds the component catalog to this conversation's system prompt"
      className="text-muted-foreground hover:text-foreground border-border/60 inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-2xs"
    >
      GenUI guidance (this chat) <span aria-hidden="true">Ãƒâ€”</span>
    </button>
  );
}

function AttachDropdown({
  conversationId,
  showGenUi,
}: {
  conversationId: string | null;
  showGenUi: boolean;
}) {
  const genUiEnabled = useGenUiToggleStore((state) =>
    genUiGuidanceFor(state.byConversation, conversationId),
  );
  const toggleGenUi = useGenUiToggleStore((state) => state.toggle);
  const handlePickImage = async () => {
    logger.debug("composer", "attach_not_wired", { message: "pick image" });
  };
  const handlePickFile = async () => {
    logger.debug("composer", "attach_not_wired", { message: "pick file" });
  };
  const handlePickGithub = async () => {
    logger.debug("composer", "attach_not_wired", { message: "pick github" });
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <TooltipIconButton tooltip={composerConfig.copy.attach} side="top">
          <Paperclip className="size-3.5" />
        </TooltipIconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start">
        <DropdownMenuItem onSelect={handlePickImage}>
          <Image className="size-3.5" />
          <span>{composerConfig.copy.addImage}</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={handlePickFile}>
          <File className="size-3.5" />
          <span>{composerConfig.copy.addFile}</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={handlePickGithub}>
          <span>{composerConfig.copy.addGithub}</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {/* On-demand GenUI guidance: nothing is sent while this is off. */} ? (
        {showGenUi ? (
          <DropdownMenuItem
            onSelect={() => toggleGenUi(conversationId)}
            aria-checked={genUiEnabled}
          >
            <span>GenUI guidance (this chat): {genUiEnabled ? "On" : "Off"}</span>
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The app's single composer instance (one definition, one live mount Ã¢â‚¬â€
 * ChatWindow owns the tag and injects it into the welcome/docked placement).
 * The box is textarea + button row only, unconditionally identical
 * everywhere; the folder scope chip renders as a separate row below it
 * (deliberate divergence from Codeg's inside-the-box row Ã¢â‚¬â€ see decisions).
 */
function Composer({
  isWelcomeDraft = false,
  isCodeSurface = false,
}: {
  /** True only on the welcome draft (drives the draft-only OpenCode chips). */
  isWelcomeDraft?: boolean;
  /** True on the Code surface (bound OpenCode conversation). */
  isCodeSurface?: boolean;
}) {
  // Why BOTH the headless hook and `ComposerPrimitive.Input` (below): the
  // primitive owns the textarea (auto-resize, submit keys, focus), while this
  // hook exposes the same composer state as VALUES so the custom send path can
  // intercept a send before the library performs it Ã¢â‚¬â€ the OpenCode draft first
  // send must be materialized and handed off, never sent to Direct /api/chat.
  // The docs present the hook as an alternative to the primitive for owning the
  // DOM outright; using both is deliberate here, and only for that interception.
  const { value: composerText, setText, send: sendViaRuntime } = unstable_useComposerInput();
  const aui = useAui();
  // True while a decision card (a permission request, or an agent question) owns
  // the keyboard. See `lib/focus.ts` for why the composer has to yield.
  const keyboardClaimed = useKeyboardClaimed();
  // Thread identity for draft persistence. Guarded: the composer also mounts
  // under runtimes where the thread item may be momentarily unavailable Ã¢â‚¬â€
  // without an identity we skip persistence rather than cross-contaminate.
  const threadKey = (() => {
    try {
      const item = aui.threadListItem.getState() as {
        remoteId?: string | null;
        id?: string | null;
      };
      return item.remoteId ?? item.id ?? null;
    } catch {
      return null;
    }
  })();
  // GenUI guidance scope: the CONVERSATION id (draft key before the first
  // send), matching runtime.ts's send-time read so the chip and the request
  // can never disagree.
  // Subscribed, not read imperatively: switching threads must re-render the
  // chip for the newly active conversation.
  const conversationScopeId = useAuiState((s) => s.threadListItem.remoteId ?? null);
  useEffect(() => {
    if (conversationScopeId === null) return;
    // The draft scope is ONE-SHOT: the first send already snapshotted its
    // value into that send's config, and a leftover draft flag must never
    // reappear as an unrelated new chat's default.
    useGenUiToggleStore.getState().setEnabled(null, false);
  }, [conversationScopeId]);
  const isOffline = useAvailabilityStore((s) => s.status === "offline");

  // Ã¢â€â‚¬Ã¢â€â‚¬ Dead-run recovery (Phase 3) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  // The third inline strip, sibling to `codeSendError` and `compactError`.
  //
  // Retry is offered ONLY when the server confirmed the run is `interrupted` AND
  // the prompt survived (`canRetry`). Those two conditions are the whole safety
  // story: a run that completed can never satisfy the first, and a run whose
  // prompt is unknown can never satisfy the second Ã¢â‚¬â€ so Retry can neither
  // duplicate a finished reply nor send an empty message. Everything else shows
  // the sentence and no button, which is the honest direction to fail.
  const recovery = useStreamRecoveryStore((s) => (threadKey ? s.byThread[threadKey] : undefined));
  const [retrying, setRetrying] = useState(false);
  const retryInterruptedRun = () => {
    if (retrying || !recovery?.canRetry || !recovery.prompt.trim()) return;
    setRetrying(true);
    try {
      // A NEW run, never a resume: appending a user turn with `startRun` starts a
      // fresh run with a new stream id and a new assistant message id. `startRun`
      // is set explicitly rather than relying on the `role === "user"` default,
      // because the runtime can be sitting in an error state after the dead
      // resume and the intent should not be inferred. The interrupted row is left
      // untouched for its retention window and is never re-driven.
      aui.thread().append({
        role: "user",
        content: [{ type: "text", text: recovery.prompt }],
        runConfig: aui.composer.getState().runConfig,
        startRun: true,
      });
      clearComposerDraft(threadKey);
      setText("");
      if (threadKey) useStreamRecoveryStore.getState().clear(threadKey);
    } finally {
      setRetrying(false);
    }
  };

  // Draft durability (Phase 3.7): restore once on mount when the box is empty
  // and a saved draft exists; persist every non-empty change; drop the key
  // when the box empties (send or manual clear). Recovery never auto-submits.
  const draftRestored = useRef(false);
  useEffect(() => {
    if (draftRestored.current || !threadKey) return;
    draftRestored.current = true;
    if (composerText) return;
    const saved = readComposerDraft(threadKey);
    if (saved) setText(saved.text);
  }, [threadKey, composerText, setText]);
  useEffect(() => {
    if (!threadKey || !draftRestored.current) return;
    writeComposerDraft(threadKey, composerText);
  }, [threadKey, composerText]);
  // Draft engine for the welcome surface. Bound threads never set
  // isWelcomeDraft, so showOpenCodeDraft is true only on the new-chat draft
  // with the OpenCode engine Ã¢â‚¬â€ never inferred, always explicit.
  const draftEngine = useWelcomeEngineStore((s) => s.engine);
  const showOpenCodeDraft = isWelcomeDraft && draftEngine === "opencode";

  // Ã¢â€â‚¬Ã¢â€â‚¬ Slash commands + compact (OpenCode surface only) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  // All OpenCode-specific composer state Ã¢â‚¬â€ command feed, runtime context,
  // compact session Ã¢â‚¬â€ is owned by the OpenCode feature via this hook. The
  // shared Composer has zero static opencode imports.
  const slashCommandsEnabled = isCodeSurface || showOpenCodeDraft;
  const openCode = useOpenCodeComposerState({
    isCodeSurface,
    showOpenCodeDraft,
    composerText,
    setText,
    threadKey,
  });

  // The library hook owns trigger detection, filtering and keyboard routing;
  // only the item list and the execute action are ours. Called unconditionally
  // (hooks may not be conditional) Ã¢â‚¬â€ an empty list simply never opens.
  //
  // Direct contributes its OWN commands here. It previously contributed none, because
  // the palette was gated on `slashCommandsEnabled` Ã¢â‚¬â€ an OpenCode-only condition Ã¢â‚¬â€
  // which left `/compact` reachable only by typing all seven characters. The gate was
  // right for the OpenCode feed and wrong for the built-in: the feed's commands cannot
  // run on Direct, but `/compact` is Direct's own and always could.
  //
  // The rows are built by a pure function rather than inline here, so the tokenÃ¢â€ â€™name
  // conversion the palette depends on is executable by a test. It was previously a
  // source-string assertion, which passed while the entry still inserted `//compact `.
  // biome-ignore lint/correctness/useExhaustiveDependencies: false positive. The body passes `composerConfig.copy.compactCommandDescription` straight into `buildDirectCompactEntries`, but Biome does not match this nested member expression against the same expression in the dependency list.
  const directSlashEntries = useMemo(
    () =>
      buildDirectCompactEntries(
        composerConfig.copy.compactCommandDescription,
        openCode.selectCommand,
      ),
    [composerConfig.copy.compactCommandDescription, openCode.selectCommand],
  );

  const slashEntries = useMemo(
    () => [
      ...(slashCommandsEnabled ? openCode.slashEntries : []),
      ...(slashCommandsEnabled ? [] : directSlashEntries),
    ],
    [slashCommandsEnabled, openCode.slashEntries, directSlashEntries],
  );
  const slash = unstable_useSlashCommandAdapter({
    commands: slashEntries,
    // No directive chip: OpenCode wants the literal `/name args` text, so the
    // library's trigger text is removed and `onExecute` writes plain text.
    removeOnExecute: true,
  });

  // Built-in /compact execution is owned by the OpenCode hook. The submit
  // interception below (`onSubmit` on the Root form) diverts a `/compact` box
  // to the hook's `runCompact` BEFORE the library's own submit handler runs.
  const { runCompact, compactError } = openCode;
  // Ã¢â€â‚¬Ã¢â€â‚¬ Direct `/compact` execution Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  // The conversation as the thread currently holds it. Read during render
  // because `useAuiState` is a subscription, not an imperative getter Ã¢â‚¬â€ the value
  // is always the latest one a render has seen, and every send re-renders before
  // the next submit can happen.
  const directThreadMessages = useAuiState(
    (s) =>
      (s.thread.messages as
        | ReadonlyArray<{
            id?: unknown;
            role?: unknown;
            parts?: unknown;
            metadata?: unknown;
          }>
        | undefined) ?? [],
  );
  // The command leaves its result IN THE TRANSCRIPT, not in composer state. That is
  // the whole point: a compaction is an event in the conversation, so it is a
  // message part the history adapter persists and the codec reloads Ã¢â‚¬â€ not React
  // state that vanishes on refresh.
  //
  // `compacting` / `compactError` are deliberately NOT touched here. They are shared
  // with the Code surface's own compact (declared at Composer.tsx:505), and driving
  // them from Direct is exactly what produced the composer toast this replaces.
  //
  // `directCompacting` is therefore a SEPARATE flag for a separate reason: it is not
  // an outcome, it is only "the summariser is running". The outcome belongs to the
  // divider in the transcript, and putting it back in the composer is the regression
  // this boundary exists to prevent.
  const [directCompacting, setDirectCompacting] = useState(false);
  const runDirectCompactCommand = async (command: DirectCompactCommandMatch) => {
    // Set BEFORE the await, not after: the whole gap this closes is the silence
    // between submit and the summariser finishing.
    setDirectCompacting(true);
    try {
      const status = await runDirectCompact({
        conversationId: threadKey,
        messages: directThreadMessages,
        command,
      });
      // `startRun: false`: the divider records what just happened, it is not a
      // prompt. No chat run, no provider call, no assistant reply.
      //
      // This is the OPTIMISTIC half only. The server already wrote the durable row
      // (`anchorMessageId`) Ã¢â‚¬â€ `thread().append()` is not a persistence path in this
      // runtime, because `adapters.history` is unset and only transported messages
      // are written. The append exists so the divider is on screen immediately; the
      // row the server wrote is what a reload replays, so exactly one divider
      // exists after a refresh.
      aui.thread().append({
        role: "assistant",
        content: [buildDividerPart(status)],
        startRun: false,
      });
      // Consumed either way: nothing to retry, and leaving the text in the box
      // would invite a second identical compaction.
      setText("");
      clearComposerDraft(threadKey);
    } catch {
      // Transport failure only Ã¢â‚¬â€ the request never produced a status, so there is
      // no outcome to represent. The text is KEPT so a retry is possible.
      logger.warn("direct", "compact.command_failed", { threadId: threadKey ?? undefined });
    } finally {
      // `finally`, not the success path: a thrown transport must not leave the
      // indicator stuck on with no way to clear it.
      setDirectCompacting(false);
    }
  };

  // The context panel's "Compress now" Ã¢â‚¬â€ routed through the SAME command handler the
  // typed `/compact` uses, not a second transport and not a direct call into
  // `runDirectCompact`.
  //
  // That routing is the whole guarantee: one path means one in-flight flag, one
  // optimistic append, one durable divider row, and the same text-retained-on-failure
  // behaviour. A shortcut straight to the transport would skip the append and leave
  // the user with no divider until a reload.
  //
  // Offered only on the Direct surface, where the command exists at all.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `runDirectCompactCommand` is a plain async function declared in this component body, so a new identity is created on every render. Depending on it would make this memo useless (it would recompute every render). The memo is keyed on the conversation it acts on instead.
  const compactFromPanel = useMemo(() => {
    if (isCodeSurface) return undefined;
    return () => {
      const command = parseDirectCompactCommand(DIRECT_COMPACT_COMMAND);
      if (command) void runDirectCompactCommand(command);
    };
  }, [isCodeSurface, directThreadMessages, threadKey]);

  const pendingInsert = useMcpStore((s) => s.pendingInsert);
  const clearPendingInsert = useMcpStore((s) => s.clearPendingInsert);
  // Browser-native spell check, toggled in Settings > Appearance.
  const spellCheckEnabled = useDesktopLayout((s) => s.spellCheck);
  useEffect(() => {
    if (pendingInsert) {
      setText(pendingInsert);
      clearPendingInsert();
    }
  }, [pendingInsert, setText, clearPendingInsert]);

  // OpenCode draft first send (Phase 4): the Direct runtime must NEVER see
  // this send (it would mint an opencode row then fail the prompt with
  // ENGINE_MISMATCH 422). Instead: snapshot once Ã¢â€ â€™ materialize via the
  // single owner Ã¢â€ â€™ stash the text as the conversation's pending first prompt
  // Ã¢â€ â€™ bind the agent tab (the focus controller navigates to /code/:id). The Code
  // surface consumes the stash into its session-bound runtime exactly once.
  // Failure keeps the text in the box (never cleared here) with a truthful
  // error; offline is already gated by the inert button below.
  const [codeSending, setCodeSending] = useState(false);
  const [codeSendError, setCodeSendError] = useState<string | null>(null);
  const sendOpenCodeDraft = async () => {
    if (codeSending || !composerText.trim()) return;
    const snapshot = captureDraftSnapshot();
    if (snapshot.engine !== "opencode") {
      // Engine flipped between render and click: fall back to the library
      // Direct send rather than dropping the user's click.
      sendViaRuntime();
      return;
    }
    setCodeSending(true);
    setCodeSendError(null);
    try {
      const created = await materializeDraft(snapshot);
      setPendingFirstMessage(created.id, composerText);
      // The one-shot pick was consumed by this handoff (carried into the row
      // by materialize): revert so it cannot leak into a later Direct draft.
      useSettingsStore.getState().revertChatTarget();
      clearComposerDraft(threadKey);
      useChatTabsStore.getState().resolveDraftId(created.id, snapshot.engine);
      // Separate shared-membership operation after pending handoff is staged.
      // Non-awaited, failure-isolated: never blocks/clears/duplicates/resends
      // the first prompt and never reported as creation/send failure.
      useChatTabsStore.getState().requestDelayedSharedOpen(created.id, "agent");
    } catch (err) {
      setCodeSendError(err instanceof Error ? err.message : String(err));
    } finally {
      setCodeSending(false);
    }
  };

  // Ã¢â€â‚¬Ã¢â€â‚¬ The single send funnel Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  // EVERY submit Ã¢â‚¬â€ Enter, the Send button, touch, programmatic Ã¢â‚¬â€ arrives here,
  // and this is the only place that decides what submitting means.
  //
  // It has to be the only place, because the library cannot be asked to defer.
  // `ComposerPrimitive.Send` performs the send from its own click handler, which
  // runs BEFORE the form's submit event; and by the time either reaches the
  // transport, assistant-ui has already created the user message AND the history
  // adapter has already persisted it. Guarding only `onSubmit` therefore guarded
  // too late: measured in the browser, `/compact` still produced a persisted user
  // row and an empty assistant row. Nothing a response says can remove those, so
  // the decision has to move in front of the library, and the library's send is
  // then invoked explicitly below.
  const handleComposerSubmit = (e: { preventDefault(): void }) => {
    // Unconditional: the Composer owns sending, so the library's own submit
    // handler never also fires.
    e.preventDefault();
    // Code/OpenCode has a session-bound compact; its `/compact` must never be
    // re-routed to Direct.
    if (openCode.shouldInterceptCompact(composerText)) {
      void runCompact();
      return;
    }
    const directCommand = isCodeSurface ? undefined : parseDirectCompactCommand(composerText);
    if (directCommand) {
      void runDirectCompactCommand(directCommand);
      return;
    }
    if (showOpenCodeDraft) {
      void sendOpenCodeDraft();
      return;
    }
    void sendViaRuntime();
  };

  return (
    <ComposerContextMenu>
      <ComposerAlerts
        codeSendError={codeSendError}
        compactError={compactError}
        recovery={recovery}
        retrying={retrying}
        onRetry={retryInterruptedRun}
      />
      {/* The trigger-popover root groups the `/` declaration below and owns the
          shared input plugin registry. It renders nothing itself. */}
      <ComposerPrimitive.Unstable_TriggerPopoverRoot>
        <ComposerPrimitive.Root
          // No onContextMenu guard here on purpose. The composer's own right-click
          // menu is triggered by `ComposerContextMenu`, which wraps this form -
          // so a stopPropagation() on this inner element ran FIRST and killed the
          // event before it could ever reach that trigger. The page-menu guard
          // lives on the trigger instead (see ComposerContextMenu), where it still
          // suppresses the app-shell menu without eating the composer's own.
          // Non-mouse presses keep bubbling so panel selection bookkeeping is
          // untouched.
          onPointerDown={(event) => {
            if (event.pointerType !== "mouse") event.stopPropagation();
          }}
          // The SINGLE send funnel, and the reason the Send button is a plain submit:
          // the library's own send cannot be intercepted from here, so the Composer
          // owns sending outright and invokes the library's send itself. See
          // `handleComposerSubmit` for the measured reason.
          onSubmit={handleComposerSubmit}
          className={cn(
            "relative flex flex-col",
            "rounded-xl border border-border/40 bg-card shadow-xs",
            "transition-shadow duration-200 ease-in-out",
            "focus-within:ring-1 focus-within:ring-ring",
          )}
        >
          {/* Textarea: the primitive owns auto-resize (controlled by the
            runtime, including programmatic clears on send) Ã¢â‚¬â€ no hand-rolled
            height hook, so paste-then-send always shrinks back. */}
          <div className="px-3 pb-1 pt-3">
            <ComposerPrimitive.Input
              autoFocus
              submitMode="enter"
              // Yield the keyboard while a decision card holds it. Both of these
              // default to TRUE in the library and TBAi never overrode them, so
              // scrolling to the bottom or starting a run would pull focus off
              // the card -- and Enter would then send an empty message instead of
              // approving. Restored as soon as the last card goes, so the
              // convenience is unchanged whenever nothing is being decided.
              unstable_focusOnScrollToBottom={!keyboardClaimed}
              unstable_focusOnRunStart={!keyboardClaimed}
              // Touch-primary devices get Return = newline instead of send, so a
              // half-typed message can't be submitted by the on-screen key
              // (matches ChatGPT / Slack / WhatsApp). Desktop is unchanged: the
              // flag only downgrades the default "enter" mode.
              unstable_insertNewlineOnTouchEnter
              // The platform's own spell checker Ã¢â‚¬â€ no bundled dictionary, no
              // library. User-controlled from Settings > Appearance, and on by
              // default (which is also the bare-textarea default, so omitting
              // the attribute would behave identically).
              spellCheck={spellCheckEnabled}
              placeholder="Send a messageÃ¢â‚¬Â¦  (Enter to send)"
              rows={1}
              className={cn(
                "w-full resize-none bg-transparent text-sm text-foreground",
                "placeholder:text-muted-foreground",
                "min-h-[2.5rem] max-h-40",
                "outline-none",
              )}
            />
          </div>

          {/* Slash-command palette. The library owns trigger detection, filtering
            and keyboard routing (plugins get first refusal on keydown, so
            Enter picks an item instead of submitting while the popover is
            open); this only supplies the items and the execute action. Mounted
            on the OpenCode surface only Ã¢â‚¬â€ see `slashCommandsEnabled`.
            The library keeps the popover open whenever the `/` trigger is
            detected, even when NOTHING matches the query Ã¢â‚¬â€ so an empty result
            would render as a small empty bordered box. The `:has` rule below
            hides the box when the item group is empty (Enter then submits the
            text normally); it depends only on the group being empty, never on
            library internals beyond the wrapper it renders. */}
          {slashEntries.length > 0 && (
            <ComposerPrimitive.Unstable_TriggerPopover
              char="/"
              adapter={slash.adapter}
              className={cn(
                "absolute bottom-full left-0 z-50 mb-1 max-h-72 w-full overflow-y-auto",
                "rounded-xl border-none p-1 glass-surface shadow-floating",
                "has-[.slash-command-items:empty]:hidden",
              )}
            >
              <ComposerPrimitive.Unstable_TriggerPopover.Action {...slash.action} removeOnExecute />
              <ComposerPrimitive.Unstable_TriggerPopoverItems className="slash-command-items">
                {(items) =>
                  items.length === 0
                    ? null
                    : items.map((item, index) => (
                        // Single-line rows (label + inline truncated description),
                        // not stacked two-line cards: 24 mixed command/skill rows
                        // scan as names first. Highlight MUST key on
                        // `data-highlighted` Ã¢â‚¬â€ that is the attribute the library
                        // sets on keyboard navigation (`data-selected` is never
                        // set, so styling it leaves arrow-key movement invisible).
                        <ComposerPrimitive.Unstable_TriggerPopoverItem
                          key={item.id}
                          item={item}
                          index={index}
                          className={cn(
                            "flex cursor-pointer flex-row items-baseline gap-2 rounded-lg px-2 py-1.5",
                            "text-sm text-popover-foreground",
                            "hover:bg-accent hover:text-accent-foreground",
                            "data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground",
                          )}
                        >
                          <span className="shrink-0 font-medium">{item.label}</span>
                          {item.description ? (
                            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                              {item.description}
                            </span>
                          ) : null}
                        </ComposerPrimitive.Unstable_TriggerPopoverItem>
                      ))
                }
              </ComposerPrimitive.Unstable_TriggerPopoverItems>
            </ComposerPrimitive.Unstable_TriggerPopover>
          )}

          {/*
          In-flight marker for a Direct `/compact`.

          Its OWN line between the textarea and the button row, deliberately: the
          button row is a fixed set of chips in a `justify-between` slot, so text
          placed inside it would shift every chip on appearance. A separate line adds
          vertical height only while compacting, which does not move anything.

          `role="status"` so the wait is announced. This is the opposite of the
          transcript divider, which carries no role because its label is static
          content; this one APPEARS, and a silent appearance is indistinguishable
          from a hung app.

          No outcome is shown here, ever. The outcome is the divider in the
          transcript; a composer-level verdict is the toast this replaced.
        */}
          {directCompacting ? (
            <p role="status" className="mx-3 mb-1 text-xs text-muted-foreground select-none">
              {composerConfig.copy.compactingContext}
            </p>
          ) : null}

          {/* Button row: attach on left, thinking/model/voice/send-stop on right */}
          <div className="flex items-end justify-between gap-1.5 px-3 pb-3 pt-2">
            {/* Left: attach */}
            <div className="flex items-end gap-1.5">
              <AttachDropdown
                conversationId={conversationScopeId}
                showGenUi={genUiControlsVisible(isCodeSurface, showOpenCodeDraft)}
              />
              {genUiControlsVisible(isCodeSurface, showOpenCodeDraft) ? (
                <GenUiChip conversationId={conversationScopeId} />
              ) : null}
            </div>

            {/* Right: thinking, model, voice, send/stop (single slot) */}
            <div className="flex items-center gap-1.5">
              {/* Thinking chip: persists to the conversation default ("Default" =
                 the provider's saved level); also sets a one-shot override for the
                 immediate next message. */}
              {/* OpenCode (both the started Code chat and the new-chat draft) renders
                 the same three independent chips Ã¢â‚¬â€ Agent, Model, Thinking Ã¢â‚¬â€ each
                 persisting to its own store column (bound conversation, or the
                 welcome-engine store in draft). Never the Direct provider chips,
                 and the Thinking chip auto-hides when the model exposes no
                 variants. Direct chat uses the thinking+model chips. */}
              {isCodeSurface || showOpenCodeDraft ? (
                <OpenCodeChipsAndRing />
              ) : (
                <>
                  <ThinkingChip />
                  {/* Model chip */}
                  <ModelChip />
                </>
              )}
              {/* Context ring: newest-message token totals against the
                model window (Direct: route metadata; Code: projected message
                tokens). Hidden until usage exists; beside send in all modes. */}
              {isCodeSurface || showOpenCodeDraft ? null : (
                <DirectContextRing
                  {...(compactFromPanel === undefined ? {} : { onCompact: compactFromPanel })}
                />
              )}
              {/* Voice Ã¢â‚¬â€ always visible, disabled (no DictationAdapter) */}
              <TooltipIconButton
                tooltip="Voice not available"
                side="top"
                className="opacity-40 pointer-events-none"
              >
                <Mic className="size-3.5" />
              </TooltipIconButton>
              {/* Single action slot (docs idiom): exactly one of Send / Cancel
                is mounted Ã¢â‚¬â€ arrow when idle, square Stop while generating.
                Same footprint, so the row never shifts on swap. While the
                backend is offline the Send primitive is replaced by an inert
                button (same footprint) that carries the "you are offline" copy:
                the draft is retained, nothing is sent or queued, and recovery
                never auto-submits.

                The BUTTON is not the gate Ã¢â‚¬â€ a disabled button only stops
                clicks. Enter (which submits the form) and any programmatic
                `aui.composer.send()` are held shut by `isSendDisabled` on the
                runtime; this swap exists for the copy and the affordance. */}
              <AuiIf condition={(s) => !s.thread.isRunning}>
                {isOffline ? (
                  <button
                    type="button"
                    disabled
                    aria-label={composerConfig.copy.sendOffline}
                    title={composerConfig.copy.sendOfflineTitle}
                    className={cn(
                      "size-7 rounded-full flex items-center justify-center",
                      "bg-accent text-accent-foreground",
                      "disabled:opacity-30 disabled:pointer-events-none",
                    )}
                  >
                    <ArrowUp className="size-3.5" />
                  </button>
                ) : showOpenCodeDraft ? (
                  <button
                    type="button"
                    onClick={() => void sendOpenCodeDraft()}
                    disabled={codeSending || !composerText.trim()}
                    aria-label={composerConfig.copy.sendMessage}
                    title={codeSendError ?? composerConfig.copy.sendMessage}
                    className={cn(
                      "size-7 rounded-full flex items-center justify-center",
                      "bg-accent text-accent-foreground",
                      "hover:bg-accent/90 active:scale-95",
                      "transition-all duration-150",
                      "disabled:opacity-30 disabled:pointer-events-none",
                    )}
                  >
                    <ArrowUp className="size-3.5" />
                  </button>
                ) : (
                  // A PLAIN submit button, not `ComposerPrimitive.Send`.
                  //
                  // The primitive sends from its own click handler, which fires before
                  // the form's submit event, so it cannot be intercepted from here and
                  // would create the `/compact` message before the funnel ever ran.
                  // Same footprint, same affordance, same disabled styling as its
                  // offline sibling above; the funnel above is the only sender.
                  // While a run is active this whole branch is unmounted (see the
                  // `AuiIf` on `!thread.isRunning`), so no re-entrant send is possible
                  // here, and `sendViaRuntime` remains the library's own send.
                  <button
                    type="submit"
                    aria-label={composerConfig.copy.sendMessage}
                    disabled={!composerText.trim()}
                    className={cn(
                      "size-7 rounded-full flex items-center justify-center",
                      "bg-accent text-accent-foreground",
                      "hover:bg-accent/90 active:scale-95",
                      "transition-all duration-150",
                      "disabled:opacity-30 disabled:pointer-events-none",
                    )}
                  >
                    <ArrowUp className="size-3.5" />
                  </button>
                )}
              </AuiIf>
              <AuiIf condition={(s) => s.thread.isRunning}>
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <ComposerPrimitive.Cancel asChild>
                        <button
                          type="button"
                          onClick={() => {
                            // Explicit server cancel for Direct runs: runs are
                            // server-owned, so the browser abort alone merely
                            // detaches. OpenCode runtime cancellation is handled
                            // by the runtime adapter's onCancel (stopComposer).
                            if (isCodeSurface) return;
                            const item = (() => {
                              try {
                                return aui.threadListItem.getState() as {
                                  remoteId?: string | null;
                                  id?: string | null;
                                };
                              } catch {
                                return null;
                              }
                            })();
                            void cancelActiveRun(item?.remoteId ?? item?.id ?? threadKey);
                          }}
                          aria-label={composerConfig.copy.stopGenerating}
                          className={cn(
                            "size-7 rounded-full flex items-center justify-center",
                            "bg-destructive text-destructive-foreground",
                            "hover:bg-destructive/90 active:scale-95",
                            "transition-all duration-150",
                            "disabled:opacity-30 disabled:pointer-events-none",
                          )}
                        >
                          <Square className="size-3.5" />
                        </button>
                      </ComposerPrimitive.Cancel>
                    </TooltipTrigger>
                    <TooltipContent side="top">{composerConfig.copy.stopGenerating}</TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </AuiIf>
            </div>
          </div>
        </ComposerPrimitive.Root>
      </ComposerPrimitive.Unstable_TriggerPopoverRoot>
    </ComposerContextMenu>
  );
}

export { Composer };
