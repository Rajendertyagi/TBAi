/** Host identity: one stable id per provider instance. */
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { GenUIHostProvider, hostIdFor, useGenUIHostId } from "@web/features/genui/hostIdentity.ts";

const seen: Array<string | null> = [];

function Probe() {
  seen.push(useGenUIHostId());
  return null;
}

function Toggle({ show }: { show: boolean }) {
  return show ? <Probe /> : null;
}

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

afterEach(() => {
  seen.length = 0;
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

function mount(
  show: boolean,
  root?: Root,
  container?: HTMLElement,
): { root: Root; container: HTMLElement } {
  const actualContainer = container ?? document.createElement("div");
  if (container === undefined) document.body.append(actualContainer);
  const actualRoot = root ?? createRoot(actualContainer);
  act(() => {
    actualRoot.render(
      <GenUIHostProvider>
        <Toggle show={show} />
      </GenUIHostProvider>,
    );
  });
  if (root === undefined) mounted.push({ root: actualRoot, container: actualContainer });
  return { root: actualRoot, container: actualContainer };
}

describe("GenUIHostProvider", () => {
  it("gives one id across a child-row remount within the same provider", () => {
    const entry = mount(true);
    const first = seen.at(-1);
    expect(first).not.toBeNull();
    // The row (the only child) unmounts and remounts; the provider stays.
    mount(false, entry.root, entry.container);
    mount(true, entry.root, entry.container);
    expect(seen.at(-1)).toBe(first);
  });

  it("gives different ids to different providers", () => {
    const a = mount(true);
    const idA = seen.at(-1);
    mount(true);
    expect(seen.at(-1)).not.toBe(idA);
    expect(a.container).not.toBeNull();
  });

  it("keeps the fallback stable per host object and distinct between objects", () => {
    const host = {};
    expect(hostIdFor(host)).toBe(hostIdFor(host));
    expect(hostIdFor({})).not.toBe(hostIdFor({}));
  });
});
