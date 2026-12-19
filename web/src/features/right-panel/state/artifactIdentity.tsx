import { createContext, useContext, useRef, type FC, type ReactNode } from "react";

/**
 * Artifact identity for one rendered markdown text part.
 *
 * `ArtifactRef.partId` is `<partIndex>:<fenceIndex>`: the part's position in the
 * assistant-ui message (the same index `s.message.parts.indexOf(s.part)`
 * reports) plus the fenced code block's ordinal inside that part. The provider
 * in `markdown-text.tsx` carries the first half; the fences rendered under it
 * claim the second half in document order.
 *
 * The fence ledger is a FRESH object per render pass, never module state: a
 * module counter would make an ordinal depend on how many times the message had
 * rendered before, while a per-pass ledger renumbers every fence deterministically
 * from zero on every pass. Renderers that find no provider return null and offer
 * no artifact action.
 */
export interface ArtifactPartIdentity {
  messageId: string;
  /** 0-based index of this text part in the assistant-ui message. */
  partIndex: number;
}

/**
 * One render pass's fence ledger.
 *
 * `next()` hands out ordinals in call order. The provider creates a new ledger
 * on every render, so every fence that re-renders in that pass re-claims in
 * document order and the sequence is reproducible.
 */
export interface FenceCounter {
  next(): number;
}

/** A fresh ledger for one render pass. */
export function createFenceCounter(): FenceCounter {
  let value = 0;
  return {
    next: () => {
      const current = value;
      value += 1;
      return current;
    },
  };
}

/** What one fence learned from its enclosing text part. */
export interface ArtifactFenceIdentity {
  messageId: string;
  /** `<partIndex>:<fenceIndex>` - the `ArtifactRef.partId` of this fence. */
  partId: string;
}

interface ArtifactIdentityValue {
  identity: ArtifactPartIdentity;
  counter: FenceCounter;
}

const ArtifactIdentityContext = createContext<ArtifactIdentityValue | null>(null);

/** The claimed identity of one fence, handed to renderers nested inside it. */
const ArtifactFenceContext = createContext<ArtifactFenceIdentity | null>(null);

export interface ArtifactIdentityProviderProps {
  identity: ArtifactPartIdentity;
  counter: FenceCounter;
  children: ReactNode;
}

/**
 * Carries one text part's `messageId` + part index to its fences.
 *
 * The context value is intentionally a new object on every render: a fresh
 * ledger must reach every fence, so all of them re-claim in document order for
 * this pass rather than keeping an ordinal from an earlier pass.
 */
export const ArtifactIdentityProvider: FC<ArtifactIdentityProviderProps> = ({
  identity,
  counter,
  children,
}) => (
  <ArtifactIdentityContext.Provider value={{ identity, counter }}>
    {children}
  </ArtifactIdentityContext.Provider>
);

/**
 * Claim this fence's ordinal in the current render pass.
 *
 * Call ONCE per rendered fence, from the component that owns the fence (the
 * code dispatcher). Returns null outside a provider.
 *
 * The claim is remembered per ledger object: a fence re-rendering on its own
 * state keeps its ordinal, while a new provider pass renumbers every fence in
 * document order.
 */
export function useClaimArtifactFence(): ArtifactFenceIdentity | null {
  const value = useContext(ArtifactIdentityContext);
  const claim = useRef<{ counter: FenceCounter; index: number } | null>(null);
  if (value === null) return null;
  if (claim.current === null || claim.current.counter !== value.counter) {
    claim.current = { counter: value.counter, index: value.counter.next() };
  }
  return {
    messageId: value.identity.messageId,
    partId: `${value.identity.partIndex}:${claim.current.index}`,
  };
}

/**
 * Hands a claimed fence identity to renderers nested inside the code
 * component (mermaid, diff, ...), so they read it without claiming a second
 * ordinal for the same fence.
 */
export const ArtifactFenceProvider: FC<{
  identity: ArtifactFenceIdentity | null;
  children: ReactNode;
}> = ({ identity, children }) => (
  <ArtifactFenceContext.Provider value={identity}>{children}</ArtifactFenceContext.Provider>
);

/**
 * The enclosing fence's identity, or null when the fence was rendered outside
 * the chat markdown provider. Read-only: it never claims an ordinal.
 */
export function useArtifactFence(): ArtifactFenceIdentity | null {
  return useContext(ArtifactFenceContext);
}

/**
 * The claimed identity as DOM attributes: `data-artifact-part-id` is
 * `<partIndex>:<fenceIndex>` and `data-artifact-message-id` names the owning
 * message. Absent outside the provider, which is what lets a renderer degrade
 * to offering no artifact action.
 */
export function artifactIdentityAttrs(
  identity: ArtifactFenceIdentity | null,
): Record<string, string> {
  return identity === null
    ? {}
    : {
        "data-artifact-message-id": identity.messageId,
        "data-artifact-part-id": identity.partId,
      };
}
