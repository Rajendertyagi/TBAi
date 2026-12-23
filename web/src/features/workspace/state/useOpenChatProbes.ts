/**
 * Bounded conversation-metadata view for the open chat refs.
 *
 * One consumer-independent cache (`conversationMeta`) owns the requests; this
 * hook is only the React view of it: it probes exactly the given refs, shares
 * in-flight requests, and re-probes only on a structural metadata invalidation
 * (never on streamed/persisted messages). Failure is an explicit `unknown`
 * verdict, never an empty success - callers must not navigate on it.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  getConversationMeta,
  getConversationMetaVersion,
  subscribeConversationMetaVersion,
} from "../../chat/state/conversationMeta";
import type { ConversationProbe } from "../../chat/state/conversationExistence";

export type ProbeMap = Readonly<Record<string, ConversationProbe | undefined>>;

export function useOpenChatProbes(refs: readonly string[]): ProbeMap {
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
  return probes;
}
