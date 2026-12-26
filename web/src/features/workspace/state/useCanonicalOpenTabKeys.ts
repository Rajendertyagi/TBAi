/**
 * Canonical open tab keys from chatTabs + shared membership (drafts included).
 *
 * Extracted from `DockviewWorkspace.tsx` for file-size hygiene (R2h audit
 * follow-up); behavior is unchanged.
 */
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useChatTabsStore, visibleTabs } from "../../chat/state/chatTabs";
import { usePreferencesStore } from "../../preferences/state/preferencesStore";

/** Derive canonical open tab keys from chatTabs + shared membership (drafts included). */
export function useCanonicalOpenTabKeys(): string[] {
  const tabState = useChatTabsStore(
    useShallow((s) => ({
      localActiveKey: s.localActiveKey,
      hasLocalDraft: s.hasLocalDraft,
      detachedRefs: s.detachedRefs,
    })),
  );
  const sharedTabs = usePreferencesStore((s) => s.snapshot?.sharedTabs);
  return useMemo(
    () => visibleTabs({ ...tabState, sharedTabs: sharedTabs ?? [] }).map((t) => t.key),
    [tabState, sharedTabs],
  );
}
