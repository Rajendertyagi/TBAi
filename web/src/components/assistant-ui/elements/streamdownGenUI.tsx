"use client";

/**
 * Lazy GenUI fence renderer.
 *
 * Registered in `STREAMDOWN_RENDERERS` for the reserved `spec` / `ui-spec`
 * fences. It owns the dynamic import of the GenUI stack (so it never enters the
 * startup chunk) and the mermaid-style failure contract: a load failure is an
 * error state with Retry, never an empty block.
 *
 * The reasoning check lives HERE, before the import: a spec fence inside a
 * reasoning panel is plain code, and must neither download the GenUI chunk nor
 * flash a loading state.
 */

import { useContext, useEffect, useState, type ComponentType, type FC } from "react";
import { useAuiState } from "@assistant-ui/react";
import type { CustomRendererProps } from "streamdown";
import { boundCodeFence } from "@/components/assistant-ui/elements/codeFenceBudget";
import { GenUIReasoningContext } from "@/features/genui/context";
import type { GenUIFenceProps } from "@/features/genui/GenUIFence";
import { resolveFenceIdentity } from "@/features/genui/identity";

let fencePromise: Promise<ComponentType<GenUIFenceProps>> | null = null;

/** One in-flight import; a rejection is cleared so Retry can re-import. */
function loadFence(): Promise<ComponentType<GenUIFenceProps>> {
  fencePromise ??= import("@/features/genui/GenUIFence")
    .then((module) => module.GenUIFence)
    .catch((cause: unknown) => {
      fencePromise = null;
      throw cause;
    });
  return fencePromise;
}

export const StreamdownGenUIRenderer: FC<CustomRendererProps> = ({ code, isIncomplete }) => {
  const inReasoning = useContext(GenUIReasoningContext);
  // The text part, narrowed from the current part (useMessagePartText is
  // deprecated). The part KEY namespaces the fence identity: two text parts in
  // one message each start their own fence numbering.
  const messageText = useAuiState((s) => (s.part.type === "text" ? s.part.text : ""));
  const partKey = useAuiState((s) => {
    if (s.part.type !== "text") return "part:0";
    if (s.part.id !== undefined) return s.part.id;
    const index = s.message.parts.findIndex((part) => part === s.part);
    return `part:${index < 0 ? 0 : index}`;
  });
  const identity = resolveFenceIdentity(partKey, messageText, code);
  const [Fence, setFence] = useState<ComponentType<GenUIFenceProps> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    // No download at all for a reasoning fence.
    if (inReasoning) return;
    let alive = true;
    // A retry starts over: drop the previous component before re-importing.
    if (attempt > 0) setFence(null);
    setError(null);
    loadFence()
      .then((component) => {
        if (alive) setFence(() => component);
      })
      .catch((cause: unknown) => {
        if (alive) setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      alive = false;
    };
  }, [attempt, inReasoning]);

  if (inReasoning) {
    return (
      <pre data-genui-reasoning-code className="overflow-x-auto text-xs">
        {boundCodeFence(code).code}
      </pre>
    );
  }

  if (error !== null) {
    return (
      <div data-genui-load-error className="border-destructive/40 rounded-md border p-3 text-xs">
        <p role="alert" className="text-destructive">
          Generated UI failed to load: {error}
        </p>
        <button
          type="button"
          className="mt-2 underline underline-offset-2"
          onClick={() => setAttempt((value) => value + 1)}
        >
          Retry
        </button>
      </div>
    );
  }

  if (Fence === null) {
    return (
      <div aria-busy className="text-muted-foreground text-2xs" data-testid="genui-loading">
        Loading UI...
      </div>
    );
  }

  return <Fence code={code} isIncomplete={isIncomplete} identity={identity} />;
};
