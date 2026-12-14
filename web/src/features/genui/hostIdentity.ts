/**
 * Per-provider host identity for the GenUI state LRU.
 *
 * The same message can be shown by two hosts (two panes), and their form state
 * must not be shared - but a remount INSIDE one host (virtualized scroll) must
 * keep it. A WeakMap keyed by the AUI client is NOT that identity: the client
 * object changes across a row remount (measured: host_1 then host_2 for one
 * provider). The provider below owns one id for its whole lifetime and is the
 * preferred source; `hostIdFor` remains only as a fallback.
 */

import { createContext, createElement, useContext, useId, type ReactNode } from "react";

const hostIds = new WeakMap<object, string>();
let nextHostId = 0;

/**
 * The id of a host object - the FALLBACK when no `GenUIHostProvider` is
 * mounted. Not stable across remounts, so mount the provider.
 *
 * @param host A per-provider object.
 * @returns A stable-while-alive, host-unique id.
 */
export function hostIdFor(host: object): string {
  const existing = hostIds.get(host);
  if (existing !== undefined) return existing;
  nextHostId += 1;
  const id = `host_${nextHostId}`;
  hostIds.set(host, id);
  return id;
}

/** The current host's id, or null outside a provider. */
export const GenUIHostContext = createContext<string | null>(null);

/**
 * Provides ONE host id for this provider instance's lifetime.
 *
 * Mount once per runtime host, INSIDE the runtime provider and around every
 * row/part - never per row.
 */
export function GenUIHostProvider({ children }: { readonly children: ReactNode }) {
  // `useId` is pure: stable for this mount, unique per tree, and never written
  // during render (a discarded render cannot consume an id). React 19 ids use
  // underscores only (_r_0_), so they are safe inside the LRU key.
  const id = useId();
  // createElement keeps this module a .ts file (no JSX).
  return createElement(GenUIHostContext.Provider, { value: id }, children);
}

/** The host id from the nearest provider, or null. */
export function useGenUIHostId(): string | null {
  return useContext(GenUIHostContext);
}
