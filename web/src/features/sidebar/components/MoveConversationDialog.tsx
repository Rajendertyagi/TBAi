/**
 * R2g workspace reassignment picker for one sidebar row.
 *
 * Owns the whole move flow: the open/running guards (checked on open AND
 * again right before the PATCH, so a chat opened or started while the dialog
 * was up is still refused), the current-binding probe (targets stay disabled
 * until it resolves; a failed probe shows an error instead of allowing a
 * blind move), the PATCH, and the window-local cleanup on success (sticky
 * placement + remembered chat for the old context).
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { sidebarConfig } from "@/config/sidebar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  reassignConversationWorkspace,
  type ConversationWorkspaceTarget,
} from "@/features/chat/state/conversationMutations";
import { useChatTabsStore, visibleTabs } from "@/features/chat/state/chatTabs";
import { useConversationActivityStore } from "@/features/chat/state/conversationActivity";
import { probeConversation } from "@/features/chat/state/conversationExistence";
import { useFoldersStore } from "@/features/folders/state/foldersStore";
import { useContextTabsStore } from "@/features/workspace/state/contextTabsStore";
import { CHATS_CONTEXT, contextForConversation } from "@/features/workspace/state/workspaceContext";

const copy = sidebarConfig.copy;

export type MoveBlockReason = "open" | "running";

/**
 * Why a reassignment must be refused right now, or null when it may proceed:
 * the chat is open in this window (its panel/host would have to remount
 * across contexts) or a turn is running/stopping.
 */
export function moveBlockReason(conversationId: string): MoveBlockReason | null {
  const isOpen = visibleTabs(useChatTabsStore.getState()).some((tab) => tab.ref === conversationId);
  if (isOpen) return "open";
  const execution = useConversationActivityStore.getState().get(conversationId)?.execution;
  if (execution === "running" || execution === "stopping") return "running";
  return null;
}

export function MoveConversationDialog({
  open,
  onOpenChange,
  conversationId,
  title,
  onMoved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversationId: string;
  title: string;
  onMoved?: () => void;
}) {
  const folders = useFoldersStore((s) => s.folders);
  const [busy, setBusy] = useState(false);
  const [currentContextKey, setCurrentContextKey] = useState<string | null>(null);
  const [probeFailed, setProbeFailed] = useState(false);

  // Reset on every open/close so a stale binding can never enable a blind
  // move; targets stay disabled until the probe resolves.
  useEffect(() => {
    if (!open) {
      setCurrentContextKey(null);
      setProbeFailed(false);
      return;
    }
    void useFoldersStore
      .getState()
      .ensureFoldersLoaded()
      .catch(() => {});
    let cancelled = false;
    void probeConversation(conversationId).then((probe) => {
      if (cancelled) return;
      if (probe.status !== "exists") {
        setProbeFailed(true);
        return;
      }
      setCurrentContextKey(contextForConversation(probe.data));
    });
    return () => {
      cancelled = true;
    };
  }, [open, conversationId]);

  const handleMove = async (target: ConversationWorkspaceTarget) => {
    // TOCTOU re-check: the chat may have opened or started running while the
    // dialog was up. Refuse truthfully instead of moving under it.
    const blocked = moveBlockReason(conversationId);
    if (blocked) {
      toast.error(blocked === "open" ? copy.moveBlockedOpen : copy.moveBlockedRunning);
      onOpenChange(false);
      return;
    }
    setBusy(true);
    try {
      await reassignConversationWorkspace(conversationId, target);
      const store = useContextTabsStore.getState();
      // Sticky placement must not snap the reopened chat back to its old
      // context; the remembered chat for the old context goes too.
      store.forgetChat(conversationId);
      if (currentContextKey) store.forgetLastChat(currentContextKey, conversationId);
      onMoved?.();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : copy.moveFailed);
    } finally {
      setBusy(false);
    }
  };

  const targetsDisabled = busy || currentContextKey === null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{copy.moveToTitle}</DialogTitle>
          <DialogDescription>{title}</DialogDescription>
        </DialogHeader>
        {probeFailed && (
          <p role="alert" className="text-xs text-destructive">
            {copy.moveFailed}
          </p>
        )}
        <div className="flex flex-col gap-1">
          <Button
            variant="outline"
            disabled={targetsDisabled || currentContextKey === CHATS_CONTEXT}
            data-testid="move-target-chats"
            onClick={() => void handleMove({ kind: "simple" })}
          >
            {copy.moveToChats}
          </Button>
          {folders.map((folder) => (
            <Button
              key={folder.id}
              variant="outline"
              disabled={targetsDisabled || currentContextKey === `project:${folder.id}`}
              data-testid={`move-target-${folder.id}`}
              onClick={() => void handleMove({ kind: "project", folderId: folder.id })}
            >
              {folder.alias || folder.name}
            </Button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
