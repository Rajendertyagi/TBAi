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

import { createContext, createElement, useContext, useState, type ReactNode } from "react";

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
  // The documented lazy-initializer pattern: the initializer runs once per
  // mount (StrictMode may call it twice and discard one result - ids then skip
  // a number, which is harmless) and the value survives child remounts, which
  // `useId` does NOT (a remounted row gets a fresh id, defeating the LRU).
  const [id] = useState(() => {
    nextHostId += 1;
    return `host_${nextHostId}`;
  });
  // createElement keeps this module a .ts file (no JSX).
  return createElement(GenUIHostContext.Provider, { value: id }, children);
}

/** The host id from the nearest provider, or null. */
export function useGenUIHostId(): string | null {
  return useContext(GenUIHostContext);
}
