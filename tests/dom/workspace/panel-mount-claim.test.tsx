/**
 * `usePanelMountClaim` retry contract.
 *
 * A host refused the claim must retry when the registry changes (the legitimate
 * owner is decided by who holds the runtime, not by mount order), and an
 * unmounted host must never claim afterwards. The real registry is used - no
 * fake beyond it.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const { usePanelMountClaim } = await import(
  "@web/features/workspace/components/usePanelMountClaim.ts"
);
const { panelRegistry } = await import("@web/features/workspace/panelRegistry.ts");

let container: HTMLElement | null = null;
let root: Root | null = null;

function ClaimProbe({ identity }: { identity: string }) {
  const owned = usePanelMountClaim(identity);
  return <div data-testid="owned" data-owned={String(owned)} />;
}

function mountProbe(identity: string): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container!);
    root.render(<ClaimProbe identity={identity} />);
  });
}

function unmountProbe(): void {
  if (!root) return;
  const current = root;
  root = null;
  act(() => current.unmount());
  container?.remove();
  container = null;
}

function owned(): string | null {
  return (
    container?.querySelector<HTMLElement>('[data-testid="owned"]')?.getAttribute("data-owned") ??
    null
  );
}

beforeEach(() => {
  for (const key of panelRegistry.claimed) panelRegistry.release(key);
});

afterEach(() => {
  unmountProbe();
  for (const key of panelRegistry.claimed) panelRegistry.release(key);
});

describe("usePanelMountClaim", () => {
  it("claims immediately when the identity is free, and releases on unmount", () => {
    mountProbe("chat:free");
    expect(owned()).toBe("true");
    expect(panelRegistry.has("chat:free")).toBe(true);
    unmountProbe();
    expect(panelRegistry.has("chat:free")).toBe(false);
  });

  it("retries a refused claim when the registry changes and becomes owned once released", () => {
    panelRegistry.claim("chat:contended");
    mountProbe("chat:contended");
    expect(owned()).toBe("false");

    act(() => panelRegistry.release("chat:contended"));
    expect(owned()).toBe("true");
    expect(panelRegistry.has("chat:contended")).toBe(true);

    unmountProbe();
    expect(panelRegistry.has("chat:contended")).toBe(false);
  });

  it("does not retry after unmount", () => {
    panelRegistry.claim("chat:gone");
    mountProbe("chat:gone");
    expect(owned()).toBe("false");
    unmountProbe();

    act(() => panelRegistry.release("chat:gone"));
    // The unmounted hook's retry would have re-claimed it here.
    expect(panelRegistry.has("chat:gone")).toBe(false);
  });
});
