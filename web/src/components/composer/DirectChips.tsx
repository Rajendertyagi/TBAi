"use client";

import { useState } from "react";
import { useAui, useAuiState } from "@assistant-ui/react";
import { cn } from "@/lib/utils";
import { Bot, Brain, Check, ChevronDown } from "lucide-react";
import { composerConfig } from "../../config/composer";
import { useSettingsStore } from "@/features/providers/state/providersStore";
import type { ReasoningLevel } from "../../types";
import { ModelOptionList } from "../chat/ModelOptionList";
import { buildModelGroups, resolveModelOwner } from "../../lib/model-groups";
import {
  applyDirectModelSelection,
  applyDirectReasoningSelection,
} from "@/features/chat/state/directSelection";
import { useDraftIdentity } from "@/features/workspace/state/workspaceContextProvider";
import { findDraftById, useContextTabsStore } from "@/features/workspace/state/contextTabsStore";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "../ui/dropdown-menu";

/**
 * The four levels, `Off` included.
 *
 * `Off` is a level, not a "default" placeholder: with it selected the provider
 * receives no thinking option and no reasoning part can come back. Naming the
 * off state honestly is what lets a reader tell thinking is disabled.
 */
export const THINKING_OPTIONS: ReadonlyArray<{ id: ReasoningLevel; label: string }> = [
  { id: "off", label: composerConfig.copy.thinkingOff },
  { id: "low", label: composerConfig.copy.thinkingLow },
  { id: "medium", label: composerConfig.copy.thinkingMedium },
  { id: "high", label: composerConfig.copy.thinkingHigh },
];

export type ConversationCustom = {
  providerId?: string | null;
  modelId?: string | null;
  reasoningLevel?: ReasoningLevel | null;
  engine?: "direct" | "opencode";
};

export function ModelChip() {
  const { providers, activeProviderId, selectedProviderId, selectedModelId, selectChatTarget } =
    useSettingsStore();
  const draftIdentity = useDraftIdentity();
  const draftPick = useContextTabsStore((s) =>
    draftIdentity ? findDraftById(s.draftsByContext, draftIdentity.draftId)?.draft.pick : undefined,
  );
  const aui = useAui();
  const remoteIdState = useAuiState((s) => s.threadListItem.remoteId ?? null);
  const custom = useAuiState((s) => s.threadListItem.custom) as ConversationCustom | undefined;
  const [open, setOpen] = useState(false);
  const isScopedDraft = Boolean(draftIdentity && !remoteIdState);

  // Every provider's models, grouped under its name (single source in
  // lib/model-groups — the picker list consumes the same groups).
  const groups = buildModelGroups(providers, activeProviderId);

  // Effective selection: per-draft pick owns unsent drafts inside a draft panel;
  // bound threads use conversation custom; legacy drafts fall back to one-shot.
  const overrideProviderId = isScopedDraft ? (draftPick?.providerId ?? null) : selectedProviderId;
  const overrideModelId = isScopedDraft ? (draftPick?.modelId ?? null) : selectedModelId;
  let currentProviderId = overrideProviderId ?? custom?.providerId ?? activeProviderId;
  let currentModelId: string | undefined;
  if (overrideModelId) {
    const owner = resolveModelOwner(groups, overrideModelId);
    if (owner) {
      currentProviderId = owner.providerId;
      currentModelId = owner.modelId;
    }
  }
  currentModelId ??= custom?.modelId ?? undefined;
  const currentProvider = providers.find((p) => p.id === currentProviderId);
  currentModelId ??= currentProvider?.model ?? "";
  const currentModel =
    groups.flatMap((g) => g.models).find((m) => m.id === currentModelId) ?? undefined;
  const label = currentModel?.label ?? currentModelId ?? composerConfig.copy.selectModel;

  const handleSelect = (providerId: string, modelId: string) => {
    let remoteId: string | null = null;
    try {
      remoteId = (aui.threadListItem.getState() as { remoteId?: string | null }).remoteId ?? null;
    } catch {
      remoteId = null;
    }
    if (!remoteId && draftIdentity) {
      useContextTabsStore.getState().patchDraftPick(draftIdentity.draftId, {
        providerId,
        modelId,
      });
      setOpen(false);
      return;
    }
    const base = (aui.threadListItem.getState().custom ?? {}) as ConversationCustom;
    applyDirectModelSelection({
      isDraft: !remoteId,
      custom: base,
      providerId,
      modelId,
      targets: {
        setOneShotProviderModel: selectChatTarget,
        updateCustom: (custom) => {
          void aui.threadListItem.updateCustom(custom);
        },
      },
    });
    setOpen(false);
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "inline-flex items-center gap-1.5 h-7 rounded-full",
            "px-2.5 text-xs text-muted-foreground hover:text-foreground",
            "hover:bg-accent/50 transition-colors cursor-pointer",
            "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          )}
        >
          <Bot className="size-3.5 shrink-0" />
          <span className="max-w-30 truncate">{label}</span>
          <ChevronDown className="size-3 shrink-0 opacity-50" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="min-w-55 p-0">
        {groups.length === 0 || groups.every((g) => g.models.length === 0) ? (
          <div className="px-3 py-6 text-center text-sm text-muted-foreground">
            {composerConfig.copy.noModels}
          </div>
        ) : (
          <ModelOptionList
            groups={groups}
            currentProviderId={currentProviderId ?? undefined}
            currentModelId={currentModelId}
            onSelect={(providerId, modelId) => handleSelect(providerId, modelId)}
            searchPlaceholder={composerConfig.copy.modelSearchPlaceholder}
            searchAriaLabel={composerConfig.copy.modelSearchAria}
            listAriaLabel={composerConfig.copy.modelListAria}
            emptyLabel={composerConfig.copy.modelEmpty}
          />
        )}
        {currentProvider && (
          <>
            <DropdownMenuSeparator />
            <div className="px-2 py-1.5 text-xs text-muted-foreground">
              {composerConfig.copy.nextMessage(
                currentProvider.name,
                currentModelId || composerConfig.copy.defaultSuffix,
              )}
            </div>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ThinkingChip() {
  const [open, setOpen] = useState(false);
  const draftIdentity = useDraftIdentity();
  const draftPick = useContextTabsStore((s) =>
    draftIdentity ? findDraftById(s.draftsByContext, draftIdentity.draftId)?.draft.pick : undefined,
  );
  const aui = useAui();
  const remoteIdState = useAuiState((s) => s.threadListItem.remoteId ?? null);
  const custom = useAuiState((s) => s.threadListItem.custom) as ConversationCustom | undefined;
  const isScopedDraft = Boolean(draftIdentity && !remoteIdState);
  // Display follows: per-draft pick (scoped draft) or one-shot override > conversation default > provider default.
  const stored = useSettingsStore((s) => s.selectedReasoningLevel);
  const providerDefault = useSettingsStore((s) => {
    const pid =
      (isScopedDraft ? draftPick?.providerId : s.selectedProviderId) ??
      custom?.providerId ??
      s.activeProviderId;
    return s.providers.find((p) => p.id === pid)?.thinking ?? "off";
  });
  const effectiveOverride = isScopedDraft
    ? ((draftPick?.reasoningLevel as ReasoningLevel | null | undefined) ?? null)
    : stored;
  const selected: ReasoningLevel = effectiveOverride ?? custom?.reasoningLevel ?? providerDefault;

  const handleSelect = (level: ReasoningLevel) => {
    setOpen(false);
    let remoteId: string | null = null;
    try {
      remoteId = (aui.threadListItem.getState() as { remoteId?: string | null }).remoteId ?? null;
    } catch {
      remoteId = null;
    }
    if (!remoteId && draftIdentity) {
      useContextTabsStore.getState().patchDraftPick(draftIdentity.draftId, {
        reasoningLevel: level,
      });
      return;
    }
    const base = (aui.threadListItem.getState().custom ?? {}) as ConversationCustom;
    applyDirectReasoningSelection<ReasoningLevel>({
      isDraft: !remoteId,
      custom: base,
      level,
      targets: {
        setOneShotReasoning: useSettingsStore.getState().setSelectedReasoningLevel,
        updateCustom: (custom) => {
          void aui.threadListItem.updateCustom(custom);
        },
      },
    });
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "inline-flex items-center gap-1.5 h-7 rounded-full",
            "px-2.5 text-xs text-muted-foreground hover:text-foreground",
            "hover:bg-accent/50 transition-colors cursor-pointer",
            "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          )}
        >
          <Brain className="size-3.5 shrink-0" />
          <span className="max-w-20 truncate">
            {THINKING_OPTIONS.find((o) => o.id === selected)?.label ?? composerConfig.copy.thinking}
          </span>
          <ChevronDown className="size-3 shrink-0 opacity-50" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="min-w-30">
        {THINKING_OPTIONS.map((opt) => (
          <DropdownMenuItem
            key={opt.id}
            className={cn(
              "justify-between",
              opt.id === selected && "bg-accent text-accent-foreground",
            )}
            onSelect={() => handleSelect(opt.id)}
          >
            {opt.label}
            {opt.id === selected && (
              <Check aria-hidden="true" className="ml-auto size-3.5 shrink-0" />
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
