import { useEffect, useState } from "react";
import { ROUTES } from "@/config/navigation";
import { useNavigate } from "react-router";
import { useAui, useAuiState } from "@assistant-ui/react";
import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  Code2,
  Copy,
  EllipsisVertical,
  Pencil,
  SquarePen,
  Trash2,
  Folder,
} from "lucide-react";
import { chatHeaderConfig } from "@/config/sidebar";
import { historyConfig } from "@/config/history";
import { logger } from "@/lib/logger";
import { isPlainEnter } from "@/lib/ime";
import { useDeleteConversation } from "@/features/chat/state/deleteConversation";
import { NEW_DRAFT_TAB_ID } from "@/features/chat/state/chatTabs";
import { probeConversation } from "@/features/chat/state/conversationExistence";
import { updateConversation } from "@/adapters/remoteThreadListAdapter";
import { apiFetch } from "@/lib/platform";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * Conversation breadcrumb header (chat routes only): workspace root crumb ›
 * chat title on the left, an overflow (⋯) menu on the right. Transparent —
 * reads as part of the message canvas, not a chrome band (codeg
 * `ConversationDetailHeader` parity, minus folder/pin/status concepts this
 * app doesn't have).
 *
 * Subscriptions are narrow primitives (title string, status string) so
 * streaming tokens never re-render it. Dialog targets are snapshotted at
 * open time, so a mid-dialog tab switch can't retarget the confirm.
 */
export function ChatHeader({ threadId }: { threadId: string }) {
  const copy = chatHeaderConfig.copy;
  const navigate = useNavigate();
  const aui = useAui();
  const removeConversation = useDeleteConversation();
  const isDraft = threadId === NEW_DRAFT_TAB_ID;

  const [rootName, setRootName] = useState(copy.workspaceFallback);
  const [rootHref, setRootHref] = useState("/workspace");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `copy.temporaryWorkspace` IS read below (`setRootName(copy.temporaryWorkspace)`), and `copy.workspaceFallback` is listed beside it so a copy/locale change re-resolves the whole crumb consistently rather than half of it. Biome's walk reports both as unused.
  useEffect(() => {
    let cancelled = false;
    // Draft (pre-creation) chat: nothing is persisted yet — show the default.
    if (isDraft) {
      setRootHref("/workspace");
      apiFetch("/api/workspace")
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!cancelled && data?.name) setRootName(data.name);
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }
    // Existing conversation: derive the crumb from its workspace mode. The probe
    // is the shared existence contract, so a 5xx ("this row is gone") is no
    // longer indistinguishable from a broken read — but neither destroys state
    // here: the header only renders a label, so every non-`exists` verdict keeps
    // today's behavior of leaving the crumb at its default. One request, same as
    // before, and the row data still arrives on the happy path.
    void (async () => {
      const probe = await probeConversation(threadId);
      if (cancelled || probe.status !== "exists") return;
      const conv = probe.data;
      if (conv.workspaceMode === "project" && conv.workspaceFolderId) {
        setRootHref("/folders");
        try {
          const res = await apiFetch(`/api/folders/${conv.workspaceFolderId}`);
          const f = res.ok ? await res.json().catch(() => null) : null;
          if (cancelled) return;
          setRootName(f ? f.alias || f.name : "Project (folder removed)");
        } catch {
          /* keep the current crumb — a folder read failure is not a 404 story */
        }
        return;
      }
      setRootHref("/workspace");
      setRootName(copy.workspaceFallback || "Chats");
    })();
    return () => {
      cancelled = true;
    };
  }, [threadId, isDraft, copy.workspaceFallback, copy.temporaryWorkspace]);

  // Narrow primitive reads: re-render only when THIS thread's title/status
  // change, never on streaming tokens or other threads' updates.
  const title = useAuiState((s) => {
    if (isDraft) return copy.newChatTitle;
    const item = s.threads.threadItems.find((t) => t.remoteId === threadId || t.id === threadId);
    return (item?.title as string | undefined) ?? copy.untitled;
  });
  const status = useAuiState((s) => {
    if (isDraft) return "draft";
    const item = s.threads.threadItems.find((t) => t.remoteId === threadId || t.id === threadId);
    return item?.status ?? "regular";
  });

  // Snapshot the action target when a dialog OPENS (not at confirm time).
  const [renameTarget, setRenameTarget] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<{
    id: string;
    title: string;
  } | null>(null);
  // Mutation failure text (server/adapter message, never invented copy).
  // Shown inside the open dialog; the runtime rolls the optimistic change
  // back, so the dialog must stay open instead of hanging silently.
  const [actionError, setActionError] = useState<string | null>(null);

  const resolveStoreId = (): string | null => {
    const items = aui.threads.getState().threadItems;
    const match =
      items.find((t) => t.remoteId === threadId) ?? items.find((t) => t.id === threadId);
    return match?.id ?? match?.remoteId ?? null;
  };

  const handleNewChat = () => navigate(ROUTES.CHAT_NEW);

  const handleRenameOpen = () => {
    const id = resolveStoreId();
    if (!id) return;
    setRenameValue(title);
    setActionError(null);
    setRenameTarget({ id, title });
  };

  const handleRenameConfirm = async () => {
    if (!renameTarget) return;
    const next = renameValue.trim();
    if (next && next !== renameTarget.title) {
      try {
        await aui.threads.item({ id: renameTarget.id }).rename(next);
      } catch (err) {
        logger.debug("chat", "rename_failed", {
          threadId,
          errorType: err instanceof Error ? err.name : typeof err,
        });
        setActionError(err instanceof Error ? err.message : "Rename failed");
        return;
      }
    }
    setRenameTarget(null);
  };

  const handleArchiveToggle = () => {
    const id = resolveStoreId();
    if (!id) return;
    const item = aui.threads.item({ id });
    // Fire-and-forget against the throwing adapter: log centrally instead of
    // surfacing unhandled rejections; the row stays truthful via rollback.
    const done = status === "archived" ? item.unarchive() : item.archive();
    void Promise.resolve(done).catch((err: unknown) => {
      logger.debug("chat", "archive_toggle_failed", {
        threadId,
        errorType: err instanceof Error ? err.name : typeof err,
      });
    });
  };

  const handleCopyId = () => {
    void navigator.clipboard?.writeText(threadId);
  };

  // Open this conversation's workspace in Code mode (managed OpenCode agent).
  // Surfaced per-conversation rather than as a rail icon so the single-gear
  // rail rule (chat + scheduler + gear) stays intact. Row-authoritative: the
  // engine column is persisted FIRST and navigation follows only on success,
  // so the /code route never disagrees with the row. A failed write keeps the
  // user on the truthful Direct surface and logs centrally.
  const handleOpenInCode = async () => {
    if (isDraft) return;
    try {
      await updateConversation(threadId, { engine: "opencode" });
    } catch (err) {
      logger.debug("chat", "open_in_code_failed", {
        threadId,
        errorType: err instanceof Error ? err.name : typeof err,
      });
      return;
    }
    navigate(ROUTES.code(threadId));
  };

  const handleDeleteOpen = () => {
    const id = resolveStoreId();
    if (!id) return;
    setActionError(null);
    setDeleteTarget({ id, title });
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    // Full deletion lifecycle (server → runtime → tabs → route via
    // useWorkspaceFocusSync). Failures stay in this dialog; nothing is removed
    // when the server refuses.
    try {
      await removeConversation(threadId);
    } catch (err) {
      logger.debug("chat", "delete_failed", {
        threadId,
        errorType: err instanceof Error ? err.name : typeof err,
      });
      setActionError(err instanceof Error ? err.message : "Delete failed");
      return;
    }
    setDeleteTarget(null);
  };

  return (
    <div className="flex h-[var(--title-bar-height)] shrink-0 items-center gap-2 border-b border-border/50 px-3">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <button
          type="button"
          onClick={() => navigate(rootHref)}
          title={rootName}
          className="flex shrink-0 items-center gap-1.5 truncate rounded text-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
        >
          <Folder aria-hidden="true" className="size-3.5 shrink-0 text-primary/80" />
          <span className="truncate">{rootName}</span>
        </button>
        <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground/50" />
        {/* Title absorbs remaining width and takes the ellipsis; the root
            crumb stays fully visible. */}
        <span className="min-w-0 flex-1 truncate text-sm text-foreground/90" title={title}>
          {title}
        </span>
      </div>
      <div className="flex shrink-0 items-center">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={copy.moreActions}
              title={copy.moreActions}
              className="flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground/60 outline-none transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
            >
              <EllipsisVertical aria-hidden="true" className="size-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={handleNewChat}>
              <SquarePen className="size-4" />
              {copy.newConversation}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {historyConfig.renameEnabled && (
              <DropdownMenuItem disabled={isDraft} onSelect={handleRenameOpen}>
                <Pencil className="size-4" />
                {copy.rename}
              </DropdownMenuItem>
            )}
            {historyConfig.archiveEnabled && !isDraft && (
              <DropdownMenuItem onSelect={handleArchiveToggle}>
                {status === "archived" ? (
                  <ArchiveRestore className="size-4" />
                ) : (
                  <Archive className="size-4" />
                )}
                {status === "archived" ? copy.unarchive : copy.archive}
              </DropdownMenuItem>
            )}
            {!isDraft && (
              <DropdownMenuItem onSelect={handleCopyId}>
                <Copy className="size-4" />
                {copy.copyId}
              </DropdownMenuItem>
            )}
            {!isDraft && (
              <DropdownMenuItem onSelect={() => void handleOpenInCode()}>
                <Code2 className="size-4" />
                {copy.openInCode}
              </DropdownMenuItem>
            )}
            {historyConfig.deleteEnabled && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  disabled={isDraft}
                  onSelect={handleDeleteOpen}
                >
                  <Trash2 className="size-4" />
                  {copy.delete}
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <Dialog
        open={renameTarget != null}
        onOpenChange={(o) => {
          if (!o) setRenameTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{copy.renameTitle}</DialogTitle>
          </DialogHeader>
          <Input
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => {
              // `isPlainEnter`, not `key === "Enter"`: accepting an IME candidate
              // also fires a keydown, so a bare check would save the rename with
              // the pinyin instead of the kanji and close the field.
              if (isPlainEnter(e)) void handleRenameConfirm();
            }}
            autoFocus
            aria-label={copy.renameTitle}
          />
          {actionError && renameTarget && (
            <p role="alert" className="text-xs text-destructive">
              {actionError}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenameTarget(null)}>
              {copy.cancel}
            </Button>
            <Button onClick={() => void handleRenameConfirm()}>{copy.save}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={deleteTarget != null}
        onOpenChange={(o) => {
          if (!o) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{copy.deleteTitle}</AlertDialogTitle>
            <AlertDialogDescription>
              {copy.deleteDescription(deleteTarget?.title ?? "")}
            </AlertDialogDescription>
            {actionError && deleteTarget && (
              <p role="alert" className="text-xs text-destructive">
                {actionError}
              </p>
            )}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{copy.cancel}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleDeleteConfirm()}>
              {copy.delete}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
