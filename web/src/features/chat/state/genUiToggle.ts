/**
 * The Direct Chat GenUI toggle (UI state).
 *
 * When on, the next Direct send asks the backend to append the catalog
 * guidance to Layer A for that turn only; when off (the default) no catalog
 * tokens are sent at all. In-memory Zustand state - a preference for the
 * session, never persisted conversation content.
 */

import { create } from "zustand";

export interface GenUiToggleState {
  readonly enabled: boolean;
  readonly setEnabled: (enabled: boolean) => void;
  readonly toggle: () => void;
}

export const useGenUiToggleStore = create<GenUiToggleState>()((set) => ({
  enabled: false,
  setEnabled: (enabled) => set({ enabled }),
  toggle: () => set((state) => ({ enabled: !state.enabled })),
}));
