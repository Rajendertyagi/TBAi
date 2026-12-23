/**
 * Bounded conversation-metadata view for the open chat refs.
 *
 * One consumer-independent cache (`conversationMeta`) owns the requests; this
 * hook is only the React view of it: it probes exactly the given refs, shares
 * in-flight requests, and re-probes only on a structural metadata invalidation
 * (never on streamed/persisted messages). Failure is an explicit `unknown`
 * verdict, never an empty success - callers must not navigate on it - and it is
 * reported together with an explicit retry that goes through the same
 * invalidation mechanism (no second cache).
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  getConversationMeta,
  getConversationMetaVersion,
  invalidateConversationMeta,
  subscribeConversationMetaVersion,
} from "../../chat/state/conversationMeta";
import type { ConversationProbe } from "../../chat/state/conversationExistence";

export type ProbeMap = Readonly<Record<string, ConversationProbe | undefined>>;

export interface OpenChatProbes {
  /** Latest verdict per requested ref (absent while the first probe runs). */
  probes: ProbeMap;
  /** Refs whose probe failed (network/5xx/unreadable) - retryable, never evicted. */
  failedRefs: readonly string[];
  /** Re-probe the failed refs through the shared invalidation mechanism. */
  retry: () => void;
}

export function useOpenChatProbes(refs: readonly string[]): OpenChatProbes {
  const refKey = refs.join("\n");
  const metaVersion = useSyncExternalStore(
    subscribeConversationMetaVersion,
    getConversationMetaVersion,
  );
  const [probes, setProbes] = useState<Record<string, ConversationProbe>>({});
  // biome-ignore lint/correctness/useExhaustiveDependencies: metaVersion is not read in the body on purpose - it is the invalidation re-trigger. Without it, local copies stay stale after a metadata mutation.
  useEffect(() => {
    let cancelled = false;
    const current = refKey ? refKey.split("\n") : [];
    // A metadata invalidation makes local copies stale: clear them before
    // re-probing so an old scope can never be displayed as if it were current.
    setProbes((previous) => {
      const next = { ...previous };
      for (const ref of current) delete next[ref];
      return next;
    });
    for (const ref of current) {
      void getConversationMeta(ref).then((probe) => {
        if (cancelled) return;
        setProbes((previous) => ({ ...previous, [ref]: probe }));
      });
    }
    return () => {
      cancelled = true;
    };
  }, [refKey, metaVersion]);

  const failedRefs = useMemo(() => {
    if (!refKey) return [] as string[];
    return refKey.split("\n").filter((ref) => probes[ref]?.status === "unknown");
  }, [probes, refKey]);

  // The retry is the existing invalidation: it rejects pre-retry in-flight
  // requests, drops cached rows and re-triggers every probe consumer.
  const retry = useCallback(() => invalidateConversationMeta(), []);

  return { probes, failedRefs, retry };
}
