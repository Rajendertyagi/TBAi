/**
 * Per-provider host identity for the GenUI state LRU.
 *
 * The same message can be shown by two hosts (two panes), and their form state
 * must not be shared - but a remount INSIDE one host (virtualized scroll) must
 * keep it. A WeakMap keyed by the host's AUI client gives exactly that: one id
 * per provider instance, stable for its lifetime, distinct between instances,
 * and collected with the provider.
 */

const hostIds = new WeakMap<object, string>();
let nextHostId = 0;

/**
 * The stable id of one chat host.
 *
 * @param host The host's AUI client (or any per-provider object).
 * @returns A stable, host-unique id.
 */
export function hostIdFor(host: object): string {
  const existing = hostIds.get(host);
  if (existing !== undefined) return existing;
  nextHostId += 1;
  const id = `host_${nextHostId}`;
  hostIds.set(host, id);
  return id;
}
