import { subscribeConversationMutations } from "@/features/chat/state/conversationMutations";
import { useCallback, useEffect, useState } from "react";
import { useAvailabilityStore } from "../../availability/availabilityStore";
import { sidebarConfig } from "../../../config/sidebar";
import { apiFetch } from "../../../lib/platform";

export interface ConversationItem {
  remoteId: string;
  title?: string;
  status?: string;
  lastMessageAt?: Date;
  engine?: string | null;
  /** Workspace binding of the conversation row (project folder or simple chat). */
  workspaceMode?: "simple" | "project" | null;
  workspaceFolderId?: string | null;
}

export interface UseConversationsListOptions {
  search?: string;
  /**
   * Newest-first key. Mirrors `SidebarSortMode` and the server's `order` param
   * one-for-one — no client-side translation, so "Newest first" actually sorts
   * by creation instead of collapsing into "last activity".
   */
  order?: "updated" | "created";
  status?: "regular" | "archived";
  limit?: number;
  /**
   * Sidebar scope. `"simple"` = non-folder chats; `"project"` = folder-bound.
   * Omit for no scope (every conversation) — which is what the archived page
   * and global search want.
   */
  workspaceMode?: "simple" | "project";
  /** One folder's project chats. Pairs with `workspaceMode: "project"`. */
  folderId?: string;
  /**
   * False pauses fetching and keeps the last page. The sidebar owns this list
   * above the section so the section's count badge survives a search, but the
   * rows are replaced by the search results while the query is active.
   */
  enabled?: boolean;
}

export interface UseConversationsListResult {
  items: ConversationItem[];
  isLoading: boolean;
  error: Error | null;
  hasMore: boolean;
  loadMore: () => void;
  refetch: () => void;
  /**
   * Rows matching the current filters across ALL pages — the section header
   * badge. Undefined until the first successful response.
   */
  total?: number;
}

/**
 * Lightweight, state-backed projection over TBAi's threadListAdapter.
 * Enforces race-condition protection (latest request wins).
 */
export function useConversationsList(
  options: UseConversationsListOptions = {},
): UseConversationsListResult {
  const {
    search = "",
    order = "updated",
    status,
    limit = 20,
    workspaceMode,
    folderId,
    enabled = true,
  } = options;

  const [items, setItems] = useState<ConversationItem[]>([]);
  const [total, setTotal] = useState<number | undefined>(undefined);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<Error | null>(null);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [page, setPage] = useState<number>(0);
  const [refreshTrigger, setRefreshTrigger] = useState<number>(0);
  // Coordinated recovery (Phase 3.8): refetch the authoritative list when
  // the backend returns. Failure retains the previous items (catch below).
  const recoveryEpoch = useAvailabilityStore((s) => s.recoveryEpoch);
  useEffect(() => {
    if (recoveryEpoch === 0) return;
    setPage(0);
    setRefreshTrigger((n) => n + 1);
  }, [recoveryEpoch]);

  const refetch = useCallback(() => {
    setPage(0);
    setRefreshTrigger((n) => n + 1);
  }, []);

  useEffect(() => {
    return subscribeConversationMutations(() => {
      refetch();
    });
  }, [refetch]);

  const loadMore = useCallback(() => {
    if (hasMore && !isLoading) {
      setPage((p) => p + 1);
    }
  }, [hasMore, isLoading]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `refreshTrigger` is a counter that is never read in the body - it is the refetch trigger. It is how a caller says "the list changed underneath you, ask the server again" when none of the query inputs (search, status, order, page) have moved.
  useEffect(() => {
    if (!enabled) {
      setIsLoading(false);
      return;
    }
    let cancelled = false;
    setIsLoading(true);
    setError(null);

    const queryOffset = 0;
    // `limit` grows with each "Load more" (offset stays 0), so clamp to the
    // server's accepted maximum instead of letting a long session request a
    // size the API rejects with a 400.
    const queryLimit = Math.min((page + 1) * limit, sidebarConfig.maxListPageSize);

    const params = new URLSearchParams();
    if (search.trim()) params.set("search", search.trim());
    if (status) params.set("status", status);
    if (order) params.set("order", order);
    // Scope is sent (never filtered client-side) so the server's WHERE clause —
    // and therefore `hasMore`/`loadMore` below — describes the rows actually
    // shown. Filtering after the fact would make paging permanently wrong.
    if (workspaceMode) params.set("workspaceMode", workspaceMode);
    if (folderId) params.set("folderId", folderId);
    params.set("limit", String(queryLimit));
    params.set("offset", String(queryOffset));

    apiFetch(`/api/conversations?${params.toString()}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP error ${res.status}`);
        return res.json() as Promise<{
          threads?: Array<{
            id: string;
            title?: string;
            status?: string;
            lastMessageAt?: string;
            engine?: string | null;
            workspaceMode?: "simple" | "project" | null;
            workspaceFolderId?: string | null;
          }>;
          total?: number;
        }>;
      })
      .then((data) => {
        if (cancelled) return;
        const rawThreads = data.threads ?? [];
        const fetchedItems: ConversationItem[] = rawThreads.map((t) => ({
          remoteId: t.id,
          title: t.title,
          status: t.status,
          lastMessageAt: t.lastMessageAt ? new Date(t.lastMessageAt) : undefined,
          engine: t.engine ?? null,
          workspaceMode: t.workspaceMode ?? null,
          workspaceFolderId: t.workspaceFolderId ?? null,
        }));
        setItems(fetchedItems);
        setTotal(typeof data.total === "number" ? data.total : fetchedItems.length);
        // At the request ceiling there may be more rows, but we will not ask
        // for them — hide the button rather than offer a click that changes
        // nothing.
        setHasMore(rawThreads.length >= queryLimit && queryLimit < sidebarConfig.maxListPageSize);
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err : new Error(String(err)));
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [search, order, status, limit, page, refreshTrigger, workspaceMode, folderId, enabled]);

  return {
    items,
    isLoading,
    error,
    hasMore,
    loadMore,
    refetch,
    total,
  };
}
