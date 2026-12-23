/**
 * Bounded, deduplicated conversation metadata for the context strip.
 *
 * The strip needs to know which project (or standalone scope) an OPEN chat
 * belongs to. Asking the server about exactly those ids is the authoritative
 * way; scanning a capped conversation list is not (an open chat older than the
 * cap silently resolves to "no chat").
 *
 * Properties:
 * - in-flight requests are shared per id;
 * - only `exists` rows are cached (a `gone`/`unknown` verdict is never treated
 *   as an existing row), with a TTL and a hard entry cap;
 * - conversation mutations clear the cache, and a probe that was in flight
 *   across a mutation is NOT cached (stale-response protection via a generation
 *   counter), though its verdict still returns to the caller that asked.
 */
import {
  probeConversation,
  type ConversationProbe,
  type ConversationRow,
} from "./conversationExistence";
import { subscribeConversationMutations } from "./conversationMutations";

/** How long an `exists` row may be served from cache. */
export const CONVERSATION_META_TTL_MS = 60_000;
/** Hard cap: the cache can never grow with the session. */
export const CONVERSATION_META_MAX_ENTRIES = 500;
/**
 * Maximum probes on the wire at once.
 *
 * One request per open chat is correct (the batch endpoint is for boot
 * reconciliation only), but a window with many shared tabs would otherwise
 * open them all in one burst. Queued probes keep their place and share the
 * same per-id promise.
 */
export const CONVERSATION_META_MAX_CONCURRENT = 6;

interface CachedRow {
  row: ConversationRow;
  at: number;
}

const cache = new Map<string, CachedRow>();
const inflight = new Map<string, Promise<ConversationProbe>>();
const versionListeners = new Set<() => void>();
let generation = 0;

let activeProbes = 0;
const probeQueue: Array<() => void> = [];

/** Run a probe within the concurrency budget; the queue preserves order. */
function runBounded(task: () => Promise<ConversationProbe>): Promise<ConversationProbe> {
  return new Promise<ConversationProbe>((resolve, reject) => {
    const start = () => {
      activeProbes += 1;
      task()
        .then(resolve, reject)
        .finally(() => {
          activeProbes -= 1;
          probeQueue.shift()?.();
        });
    };
    if (activeProbes < CONVERSATION_META_MAX_CONCURRENT) start();
    else probeQueue.push(start);
  });
}

// Message persistence cannot change a row's scope metadata, so only
// `metadata` mutations invalidate this cache (no refetch per streamed message).
subscribeConversationMutations((reason) => {
  if (reason === "metadata") invalidateConversationMeta();
});

/** Subscribe to metadata invalidations (for consumers holding local copies). */
export function subscribeConversationMetaVersion(listener: () => void): () => void {
  versionListeners.add(listener);
  return () => {
    versionListeners.delete(listener);
  };
}

/** Monotonic invalidation version; a changed value means local copies are stale. */
export function getConversationMetaVersion(): number {
  return generation;
}

/** Drop cached rows (all, or the given ids) and reject stale in-flight results. */
export function invalidateConversationMeta(ids?: readonly string[]): void {
  generation += 1;
  for (const listener of versionListeners) listener();
  if (!ids) {
    cache.clear();
    return;
  }
  for (const id of ids) cache.delete(id);
}

/** A fresh cached row, or undefined when absent/expired. */
export function peekConversationMeta(id: string): ConversationRow | undefined {
  const hit = cache.get(id);
  if (!hit) return undefined;
  if (Date.now() - hit.at > CONVERSATION_META_TTL_MS) {
    cache.delete(id);
    return undefined;
  }
  return hit.row;
}

/** Probe one conversation id through the shared cache. Never throws. */
export function getConversationMeta(id: string): Promise<ConversationProbe> {
  const hit = peekConversationMeta(id);
  if (hit) return Promise.resolve({ status: "exists", data: hit });
  const running = inflight.get(id);
  if (running) return running;

  const startedAt = generation;
  const promise = runBounded(() => probeConversation(id))
    .then((probe) => {
      if (probe.status === "exists" && startedAt === generation) {
        // Delete-then-set keeps the Map's insertion order as recency order.
        cache.delete(id);
        cache.set(id, { row: probe.data, at: Date.now() });
        while (cache.size > CONVERSATION_META_MAX_ENTRIES) {
          const oldest = cache.keys().next().value as string | undefined;
          if (oldest === undefined) break;
          cache.delete(oldest);
        }
      }
      return probe;
    })
    .finally(() => {
      inflight.delete(id);
    });
  inflight.set(id, promise);
  return promise;
}
