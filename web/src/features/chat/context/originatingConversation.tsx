import { createContext, memo, useContext, type ReactNode } from "react";

/**
 * The conversation that rendered the current message/markdown surface.
 *
 * Owner: the chat feature, because this is conversation IDENTITY - the same
 * thing `chatTabs`, the conversation probe and the chat header speak about.
 * The markdown renderer (components) reads it to route links, and the
 * right-panel workbench consumes it to pick the originating chat's scope;
 * neither re-derives it from "whatever is active".
 *
 * A draft has no conversation id yet and supplies null: link routing then has
 * no workbench scope to target and falls back to the OS browser.
 */
const OriginatingConversationContext = createContext<string | null>(null);

/**
 * Memoized provider: the value is the id itself, so re-rendering the chat host
 * for unrelated state must not re-render every markdown block underneath.
 */
export const OriginatingConversationProvider = memo(function OriginatingConversationProvider({
  conversationId,
  children,
}: {
  conversationId: string | null;
  children: ReactNode;
}) {
  return (
    <OriginatingConversationContext.Provider value={conversationId}>
      {children}
    </OriginatingConversationContext.Provider>
  );
});

/** The originating conversation id, or null outside a bound chat surface. */
export function useOriginatingConversationId(): string | null {
  return useContext(OriginatingConversationContext);
}
