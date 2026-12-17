/**
 * The workbench toggle in the top-right chrome cluster.
 *
 * This button is the recovery affordance: hiding the workbench unmounts the
 * panel (and its own collapse button) entirely, so the always-mounted toggle is
 * the only way back other than the Ctrl+Shift+B shortcut. It must reflect the
 * store and flip it in both directions.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const { RightEdgeChrome } = await import("@web/components/RightEdgeChrome.tsx");
const { useDesktopLayout } = await import("@web/features/desktop/state/desktopLayout.ts");

let container: HTMLElement;
let root: Root;

function mount(): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(<RightEdgeChrome />);
  });
}

function toggle(): HTMLElement {
  const button = container.querySelector<HTMLElement>('button[aria-label="Toggle workbench"]');
  if (!button) throw new Error("workbench toggle not rendered");
  return button;
}

function click(element: HTMLElement): void {
  act(() => element.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

beforeEach(() => {
  useDesktopLayout.setState({ rightPanelVisible: true });
  mount();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the always-mounted workbench toggle", () => {
  it("reflects rightPanelVisible in aria-pressed", () => {
    expect(toggle().getAttribute("aria-pressed")).toBe("true");

    act(() => useDesktopLayout.getState().setRightPanelVisible(false));
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
  });

  it("flips the store on click and flips it back", () => {
    click(toggle());
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(false);
    expect(toggle().getAttribute("aria-pressed")).toBe("false");

    click(toggle());
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(true);
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
  });

  it("stays mounted while the panel is hidden", () => {
    act(() => useDesktopLayout.getState().setRightPanelVisible(false));
    // The panel unmounts (asserted in the shell suite); the toggle does not.
    expect(toggle()).not.toBeNull();
  });
});
