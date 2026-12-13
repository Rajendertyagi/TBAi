/** The visible ON state of the Direct GenUI toggle. */
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useGenUiToggleStore } from "@web/features/chat/state/genUiToggle.ts";
import { GenUiChip } from "@web/components/Composer.tsx";

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

afterEach(() => {
  useGenUiToggleStore.setState({ enabled: false });
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

async function mountChip(): Promise<{ root: Root; container: HTMLElement }> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = () =>
    act(() => {
      root.render(<GenUiChip />);
    });
  render();
  const entry = { root, container, render };
  mounted.push(entry);
  return entry;
}

describe("GenUI composer chip", () => {
  it("is hidden while the toggle is off", async () => {
    const { container } = await mountChip();
    expect(container.querySelector("[data-genui-chip]")).toBeNull();
  }, 30000);

  it("appears when on, is pressed, and one click turns it off", async () => {
    const entry = await mountChip();
    await act(async () => {
      useGenUiToggleStore.setState({ enabled: true });
      entry.root.render(<GenUiChip />);
    });
    const chip = entry.container.querySelector<HTMLButtonElement>("[data-genui-chip]");
    expect(chip).not.toBeNull();
    expect(chip?.getAttribute("aria-pressed")).toBe("true");

    await act(async () => {
      chip?.click();
    });
    expect(useGenUiToggleStore.getState().enabled).toBe(false);
    expect(entry.container.querySelector("[data-genui-chip]")).toBeNull();
  }, 30000);
});
