"use client";

import { useWelcomeEngineStore, type WelcomeEngine } from "../state/welcomeEngine";
import { EnginePicker } from "@/components/EnginePicker";
import { useDraftIdentity } from "@/features/workspace/state/workspaceContextProvider";
import { findDraftById, useContextTabsStore } from "@/features/workspace/state/contextTabsStore";

/**
 * Engine switch for the welcome draft surface. Inside a draft panel, reads and
 * writes that draft's own pick in `contextTabsStore` (never shared global
 * state); outside one (legacy/harness), falls back to `useWelcomeEngineStore`.
 */
export function WelcomeEnginePicker() {
  const draftIdentity = useDraftIdentity();
  const draftEngine = useContextTabsStore((s) =>
    draftIdentity
      ? (findDraftById(s.draftsByContext, draftIdentity.draftId)?.draft.pick?.engine ?? "direct")
      : null,
  );
  const welcomeEngine = useWelcomeEngineStore((s) => s.engine);
  const setWelcomeEngine = useWelcomeEngineStore((s) => s.setEngine);

  const engine: WelcomeEngine = draftEngine ?? welcomeEngine;
  const handleChange = (next: WelcomeEngine) => {
    if (draftIdentity) {
      useContextTabsStore.getState().patchDraftPick(draftIdentity.draftId, {
        engine: next,
        agent: "",
        model: "",
        variant: "",
      });
      return;
    }
    setWelcomeEngine(next);
  };

  return <EnginePicker value={engine} onChange={handleChange} />;
}
