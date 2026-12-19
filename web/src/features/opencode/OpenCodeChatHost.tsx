"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { AssistantRuntimeProvider, AuiConfig, Tools } from "@assistant-ui/react";
import { DevToolsGate } from "@/components/DevToolsGate";
import { ChatWindow } from "@/components/ChatWindow";
import { OriginatingConversationProvider } from "@/features/chat/context/originatingConversation";
import { ThreadBootSkeleton } from "@/components/assistant-ui/elements/thread-boot-skeleton";
import { appToolkit } from "@/tools/toolkit";
import { OPENCODE_INIT_TIMEOUT_MS } from "@/features/opencode/config";
import { useOpenCodeRuntime } from "./useOpenCodeRuntime";
import { useAvailabilityStore } from "../availability/availabilityStore";
import { useOpenCodeCapabilities } from "./useOpenCodeCapabilities";
import {
  useOpenCodeConversationConfig,
  type OpenCodeConversationConfig,
} from "./useOpenCodeConversationConfig";
import { useResolvedOpenCodeModel } from "./resolveOpenCodeModel";
import { hydrateAutoPolicy } from "./sessionAutoPolicy";
import { shouldReconnectForEpoch } from "./recoveryEpoch";
import { OpenCodeRuntimeContext } from "./opencodeRuntimeContext";
import { OpenCodeActivityPublisher } from "./openCodeActivityPublisher";
import { FirstPromptHandoff } from "./FirstPromptHandoff";
import { bootstrapOpenCodeSession } from "./sessionBootstrap";
import { OpenCodeIsolationBoundary } from "./OpenCodeIsolationBoundary";
import { OpenCodeStatus } from "./OpenCodeStatus";
import { OpenCodePermissions } from "./OpenCodePermissions";
import { OpenCodeQuestions } from "./OpenCodeQuestions";

import { OpenCodeRecoveryNotice } from "./OpenCodeRecoveryNotice";
import { OpenCodePrimaryStatus } from "./OpenCodePrimaryStatus";
import { OpenCodeLifecycleNotice } from "./OpenCodeLifecycleNotice";
import { OpenCodeSessionRow } from "./OpenCodeSessionRow";
import { usePublishChatSend } from "../right-panel/browser/fixWithAi";
import { ArtifactSourceBridge } from "../right-panel/artifact/liveSource";

/**
 * Thin activation gate for one OpenCode conversation.
 *
 * A Dockview panel mounts this host as soon as it is created, but its expensive
 * runtime (session bootstrap, capabilities/config reads, event stream) must not
 * start until the panel is first activated. Until then the gate renders a
 * lightweight, DOM-identifiable placeholder that runs no OpenCode hooks. Once
 * activated it mounts `ActivatedOpenCodeChatHost`, which stays mounted for the
 * life of the panel — hiding or moving the panel never tears it down, and a
 * genuine disposal unmounts the whole panel (Phase D clears activation state
 * there). The gate is one-way: a true value latches, so a later false value
 * cannot unmount an already-started runtime.
 *
 * `activated` defaults to `true` so direct mounts (tests, non-Dockview hosts)
 * keep the full runtime. Only the Dockview panel passes the workspace
 * activation signal.
 */
export function OpenCodeChatHost({
  conversationId,
  activated = true,
}: {
  conversationId: string;
  activated?: boolean;
}) {
  const [hasActivated, setHasActivated] = useState(activated);

  useEffect(() => {
    if (activated) setHasActivated(true);
  }, [activated]);

  if (!hasActivated) {
    return (
      <div
        className="flex h-full min-h-0 flex-col"
        data-testid="opencode-dormant-panel"
        data-conversation-id={conversationId}
      />
    );
  }

  return <ActivatedOpenCodeChatHost conversationId={conversationId} />;
}

/**
 * Route-independent OpenCode chat host. Owns the full production lifecycle for
 * one conversation: session bootstrap, runtime wiring, recovery, auto-policy
 * hydration, and the agent-mode ChatWindow composition. The conversation id is
 * canonical identity from chatTabs; route validation stays in the route adapter.
 *
 * Mounted only after the gate above records first activation. Once mounted it
 * stays mounted for the life of the panel — hiding or moving the panel never
 * tears it down, so no session is re-bootstrapped on revisit.
 */
function ActivatedOpenCodeChatHost({ conversationId }: { conversationId: string }) {
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  // The session's directory scope, delivered by the same backend call that
  // mints `sessionId`. It is what makes the runtime's event subscription reach
  // the real session stream instead of OpenCode's unscoped `/event` stub —
  // without it a finished reply only appears after a history reload. Kept
  // beside the id so the two are always set together and never used apart.
  const [eventDirectory, setEventDirectory] = useState<string | null>(null);
  // True only when the backend verified and adopted an existing live session.
  // Set with the id/directory from the same bootstrap result, because it
  // describes that exact session.
  const [reusedExistingSession, setReusedExistingSession] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Init attempt counter: bumping it re-runs the session fetch (a single,
  // idempotent "start one server / resume one session" call — never a poll).
  const [attempt, setAttempt] = useState(0);
  // Bounded: if session init takes longer than the config window, surface a
  // retry affordance instead of leaving "Starting OpenCode…" stuck forever.
  const [timedOut, setTimedOut] = useState(false);

  // Prompt-level defaults: the runtime attaches the conversation's persisted
  // agent/model to every new turn, so a session never depends on the OpenCode
  // server's implicit default. Both come from the live config + capabilities
  // (never the Direct-chat provider state).
  //
  // `defaultModel` is the RESOLVED reference actually sent. `serverDefault` is
  // what the OpenCode catalogue advertises for a reader who has never chosen a
  // model — without it a brand-new Code conversation resolves to nothing, and a
  // turn sent with no model does nothing at all. Named apart because they are
  // different things and conflating them is how the blank state reappears.
  const config = useOpenCodeConversationConfig(conversationId);
  const { models, defaultModel: serverDefault } = useOpenCodeCapabilities();
  const defaultModel = useResolvedOpenCodeModel(
    config?.opencodeModel ?? null,
    models,
    serverDefault,
  );
  const defaultAgent = config?.opencodeAgent ?? undefined;
  const defaultModelWithVariant = defaultModel
    ? { ...defaultModel, ...(config?.opencodeVariant ? { variant: config.opencodeVariant } : {}) }
    : undefined;

  const retry = useCallback(() => {
    setError(null);
    setTimedOut(false);
    // L3: the `invalidateBootstrap(agentId)` call was DELETED on 2026-10-22.
    //
    // It was an empty function, and what it PROMISED - "do not spawn a
    // concurrent request while one is in flight" - is already guaranteed: the
    // bootstrap map self-cleans in its own `finally`, so a failed attempt is
    // gone by the time the reader presses Retry, and an attempt still in
    // flight is shared rather than duplicated. A function that promises a reset
    // and does nothing is worse than its absence, because the caller reads it
    // as a guarantee it does not have.
    //
    // The retry itself is the `attempt` lever: it re-runs the effect, which
    // calls `bootstrapOpenCodeSession` again.
    setAttempt((n) => n + 1);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `sessionId` is SET by this effect (line below), so depending on it would re-run the whole session bootstrap as soon as the id arrives - bootstrapping a second session for the one it just created. The bootstrap is keyed on `conversationId` and on `attempt` (the retry lever) by design.
  useEffect(() => {
    if (!conversationId?.trim()) {
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onTimeout = () => {
      if (!cancelled && !sessionId) {
        setTimedOut(true);
      }
    };
    // A timed-out retry re-attempts after the fetch resolves so the in-flight
    // call is not orphaned; clear it on any resolution.
    timer = setTimeout(onTimeout, OPENCODE_INIT_TIMEOUT_MS);

    bootstrapOpenCodeSession(conversationId)
      .then((data) => {
        if (cancelled) return;
        setTimedOut(false);
        if (!data.directory) {
          setError("OpenCode session workspace could not be resolved");
          return;
        }
        // Both are set in one update, so the runtime — which only mounts once
        // `sessionId` exists — always builds its event subscription from a
        // client that already carries the scope.
        setEventDirectory(data.directory);
        setReusedExistingSession(data.reusedExistingSession);
        setSessionId(data.sessionId);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setTimedOut(false);
        setError(e instanceof Error ? e.message : "Could not start OpenCode session");
      })
      .finally(() => {
        if (timer) clearTimeout(timer);
      });

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [conversationId, attempt]);

  if (error || timedOut) {
    return (
      <div className="flex flex-col items-center gap-3 p-6 text-sm">
        <span className="text-destructive">
          {error ?? "OpenCode session did not start in time"}
        </span>
        <button
          type="button"
          onClick={retry}
          className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-foreground transition-colors hover:bg-accent/50"
        >
          <RefreshCw className="size-3.5" />
          Retry
        </button>
      </div>
    );
  }
  if (!sessionId) {
    // Session not yet resolved: show the message-shaped boot skeleton inside
    // the normal content surface (the AppShell chrome stays visible). This is
    // a loading surface, not fake readiness — the existing session
    // creation/resume flow continues unchanged and the runtime mounts once
    // `sessionId` exists.
    return (
      <div className="flex h-full min-h-0 flex-col overflow-y-auto px-4 py-6 pb-4">
        <ThreadBootSkeleton />
      </div>
    );
  }

  // Runtime is created only once a valid session id exists, so initialSessionId
  // is never stale (the hook reads it on first mount).
  return (
    <AgentRuntime
      sessionId={sessionId}
      eventDirectory={eventDirectory}
      defaultModel={defaultModelWithVariant}
      defaultAgent={defaultAgent}
      conversationId={conversationId}
      conversationConfig={config}
      reusedExistingSession={reusedExistingSession}
    />
  );
}

function AgentRuntime({
  sessionId,
  eventDirectory,
  defaultModel,
  defaultAgent,
  conversationId,
  conversationConfig,
  reusedExistingSession,
}: {
  sessionId: string;
  eventDirectory: string | null;
  defaultModel?: { providerID: string; modelID: string; variant?: string };
  defaultAgent?: string;
  /** The TBAi conversation this session belongs to — the Auto shield's owner. */
  conversationId: string;
  /**
   * The conversation's complete config, fetched once by the activated host and
   * passed down. `opencodeAutoApprove` on it is the Auto shield's single source
   * of truth — no second read, no store, no global.
   */
  conversationConfig: OpenCodeConversationConfig | null;
  /** Verified session reuse, from the same bootstrap result that produced `sessionId`. */
  reusedExistingSession: boolean;
}) {
  const { runtime, reconnect, reconcileAutoApprove, controller } = useOpenCodeRuntime(
    sessionId,
    conversationId,
    defaultModel,
    defaultAgent,
    eventDirectory,
  );

  // Global backend recovery triggers the existing native controller rebuild
  // and state reconciliation. Mount-time reconnect is deliberately skipped:
  // the controller was just created, so replacing it while the first thread
  // switch or append is pending can invalidate that operation. A stale
  // non-zero epoch must not reconnect; only an epoch change while mounted
  // represents a genuine recovery.
  const recoveryEpoch = useAvailabilityStore((s) => s.recoveryEpoch);
  const seenRecoveryEpochRef = useRef(recoveryEpoch);
  useEffect(() => {
    const decision = shouldReconnectForEpoch({
      sessionId,
      recoveryEpoch,
      seenRecoveryEpoch: seenRecoveryEpochRef.current,
    });
    seenRecoveryEpochRef.current = decision.seenRecoveryEpoch;
    if (decision.reconnect) reconnect();
  }, [recoveryEpoch, sessionId, reconnect]);

  // Hydrate the runtime policy cache the moment the authoritative config is
  // known. The cache is keyed by the OpenCode sessionId (the identity the
  // event-time read has), so this is the one place that holds both the session
  // id and the conversation config. When Auto is on, reconcile any request that
  // was already pending before the config arrived — the same responder the
  // toggle write path uses, so a late config can never leave a request stuck.
  useEffect(() => {
    if (!sessionId || !conversationConfig) return;
    hydrateAutoPolicy(sessionId, conversationConfig.opencodeAutoApprove);
    if (conversationConfig.opencodeAutoApprove) {
      void reconcileAutoApprove?.().catch(() => undefined);
    }
  }, [sessionId, conversationConfig, reconcileAutoApprove]);

  // First-prompt handoff lives in <FirstPromptHandoff/>. It fires the stashed
  // draft prompt exactly once, and only after the native runtime's main thread
  // is bound to this session id. Claim-guarded, so remounts and reconnects can
  // never refire it: the claim persists before the append, and the stash clears
  // after the runtime accepts the prompt. Async failures unclaim for an explicit
  // retry and surface in-thread; the prompt is never auto-replayed.

  // Code mode needs its OWN tool-renderer registration.
  //
  // `AuiConfig` is scoped to the provider it is passed to, and this view mounts
  // its own `AssistantRuntimeProvider` (the runtime is the OpenCode one, not
  // the chat one). Without this, the registry read by `part.toolUI`
  // (`s.tools.toolUIs`) is empty here, so EVERY tool part fell through to the
  // generic `ToolFallback` — which is why Code mode never showed a rich tool
  // UI at all, no matter how the toolkit was populated.
  //
  // Safe to reuse the same resource: `Tools` also registers its entries with
  // model context, but the OpenCode runtime never reads model context (it
  // builds prompts server-side from OpenCode's own tool list), so that half is
  // inert here. Only the renderer half takes effect.
  const config = useMemo(() => AuiConfig({ tools: Tools({ toolkit: appToolkit }) }), []);

  // The composer's session-dependent seams read from here (the Shield chip's
  // reconcile path, and the built-in `/compact` action's session/directory/
  // model). Memoized so the provider value is stable for the life of the
  // client; a reconnect rebuilds the client and updates it.
  const runtimeContext = useMemo(
    () => ({
      conversationId,
      config: conversationConfig,
      sessionId,
      reconcileAutoApprove,
      directory: eventDirectory,
      compact: controller.compact,
      setDesiredSelection: controller.setDesiredSelection,
      reconcileStagedRevert: controller.reconcileStagedRevert,
      ...(defaultModel
        ? {
            providerID: defaultModel.providerID,
            modelID: defaultModel.modelID,
            ...(defaultModel.variant ? { variant: defaultModel.variant } : {}),
          }
        : {}),
    }),
    [
      conversationId,
      conversationConfig,
      sessionId,
      reconcileAutoApprove,
      eventDirectory,
      defaultModel,
      controller,
    ],
  );

  return (
    <OpenCodeIsolationBoundary>
      <OpenCodeRuntimeContext.Provider value={runtimeContext}>
        <AssistantRuntimeProvider runtime={runtime} config={config}>
          <OpenCodeSendBridge conversationId={conversationId} config={conversationConfig} />
          <OpenCodeActivityPublisher conversationId={conversationId} />
          {/* Artifact source registry: this runtime's live messages, keyed by
              the conversation they belong to. */}
          <ArtifactSourceBridge conversationId={conversationId} />
          <FirstPromptHandoff
            conversationId={conversationId}
            sessionId={sessionId}
            runtime={runtime}
            sendWithId={controller.sendMessage}
          />
          <div className="flex h-full min-h-0 flex-col">
            <OpenCodeSessionRow />
            <OpenCodePermissions />
            <div className="min-h-0 flex-1">
              {/* Message-originating identity: a link clicked in this session
                  targets this conversation's workbench scope. */}
              <OriginatingConversationProvider conversationId={conversationId}>
                <ChatWindow
                  mode="agent"
                  composerExtras={{
                    // Interactive: natural height, above the reserved row.
                    interactive: <OpenCodeQuestions />,
                    // Status: transient presentations only — the primary owns the
                    // active turn, the notice states what the reuse verified.
                    // Primary first so it occupies the top line when the row wraps.
                    status: (
                      <>
                        <OpenCodePrimaryStatus />
                        <OpenCodeLifecycleNotice />
                        <OpenCodeRecoveryNotice
                          key={sessionId}
                          reusedExistingSession={reusedExistingSession}
                          sessionId={sessionId}
                        />
                      </>
                    ),
                    // The connection heart keeps its own constant-height row
                    // outside the reserved status row; its popover is an overlay.
                    below: <OpenCodeStatus compact onReconnect={reconnect} />,
                  }}
                />
              </OriginatingConversationProvider>
            </div>
          </div>
          <DevToolsGate />
        </AssistantRuntimeProvider>
      </OpenCodeRuntimeContext.Provider>
    </OpenCodeIsolationBoundary>
  );
}

/**
 * Publishes this host's send action to the hoisted workbench (see
 * `right-panel/state/chatSendBridge`), keyed by the conversation's workspace
 * scope. The config is the same authoritative row the session row renders.
 */
function OpenCodeSendBridge({
  conversationId,
  config,
}: {
  conversationId: string;
  config: OpenCodeConversationConfig | null;
}) {
  usePublishChatSend(
    conversationId,
    config
      ? { workspaceMode: config.workspaceMode, workspaceFolderId: config.workspaceFolderId }
      : null,
  );
  return null;
}
