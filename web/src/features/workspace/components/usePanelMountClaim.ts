/**
 * Defensive duplicate-mount guard for runtime-bearing panels.
 *
 * Dockview guarantees unique panel ids, but two panels with different ids could
 * still carry the same canonical tab key and therefore mount two live runtimes
 * for one conversation. Claiming by runtime identity makes the second host
 * render a safe placeholder instead. The claim is released on unmount
 * (idempotent).
 *
 * A refused host RETRIES when the registry changes: the legitimate owner is
 * decided by who holds the runtime, not by mount order, so a panel restored
 * before the aliased draft host cannot permanently starve it.
 *
 * The claim is acquired in an effect, not a render-phase state initializer:
 * StrictMode double-invokes render, so a render-phase claim would leak a
 * never-released claim from the discarded render. Effect setup/cleanup pairs
 * are balanced by React, so the claim survives StrictMode remounts.
 *
 * Placeholder-first tradeoff: `owned` starts `false`, so the first paint shows
 * the "already open in another panel" placeholder for one frame before the
 * effect claims the key and mounts the host. This is deliberate - it guarantees
 * that two panels racing for the same canonical key can NEVER both mount a
 * runtime, even under StrictMode double-render.
 */
import { useEffect, useState } from "react";
import { panelRegistry } from "../panelRegistry";

/** Returns true when this component owns the host for `identity`. */
export function usePanelMountClaim(identity: string): boolean {
  const [owned, setOwned] = useState(false);
  useEffect(() => {
    let acquired = panelRegistry.claim(identity);
    setOwned(acquired);
    let unsubscribe: (() => void) | null = null;
    if (!acquired) {
      unsubscribe = panelRegistry.subscribe(() => {
        if (acquired) return;
        acquired = panelRegistry.claim(identity);
        if (!acquired) return;
        setOwned(true);
        unsubscribe?.();
        unsubscribe = null;
      });
    }
    return () => {
      unsubscribe?.();
      if (acquired) panelRegistry.release(identity);
    };
  }, [identity]);
  return owned;
}
