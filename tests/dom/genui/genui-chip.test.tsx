/** The visible ON state of the Direct GenUI toggle, per conversation. */
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useGenUiToggleStore } from "@web/features/chat/state/genUiToggle.ts";
import { GenUiChip } from "@web/components/Composer.tsx";

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

afterEach(() => {
  useGenUiToggleStore.setState({ byConversation: {} });
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

async function mountChip(
  conversationId: string | null,
): Promise<{ root: Root; container: HTMLElement }> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(<GenUiChip conversationId={conversationId} />);
  });
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

describe("GenUI composer chip", () => {
  it("is hidden while the toggle is off for this conversation", async () => {
    const { container } = await mountChip("conv_a");
    expect(container.querySelector("[data-genui-chip]")).toBeNull();
  }, 30000);

  it("shows only for the conversation it is on for", async () => {
    await act(async () => {
      useGenUiToggleStore.getState().toggle("conv_a");
    });
    const a = await mountChip("conv_a");
    const b = await mountChip("conv_b");
    expect(a.container.querySelector("[data-genui-chip]")).not.toBeNull();
    expect(b.container.querySelector("[data-genui-chip]")).toBeNull();
  }, 30000);

  it("is pressed and one click turns it off", async () => {
    await act(async () => {
      useGenUiToggleStore.getState().toggle("conv_a");
    });
    const entry = await mountChip("conv_a");
    const chip = entry.container.querySelector<HTMLButtonElement>("[data-genui-chip]");
    expect(chip).not.toBeNull();
    expect(chip?.getAttribute("aria-pressed")).toBe("true");

    await act(async () => {
      chip?.click();
    });
    expect(useGenUiToggleStore.getState().byConversation["conv_a"] ?? false).toBe(false);
    expect(entry.container.querySelector("[data-genui-chip]")).toBeNull();
  }, 30000);
});
