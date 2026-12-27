/**
 * R2c verification: right-panel visibility and width persist across reload
 * (device-local `desktopLayout`), while transient UI (terminal, search) does
 * not. CURRENT MODE has a single hoisted RightPanel with no `selectedTool`
 * state, so "selected tool resets on reload" is satisfied by absence.
 */
import { beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { useDesktopLayout } from "@web/features/desktop/state/desktopLayout";
import { RIGHT_PANEL_DEFAULT_WIDTH } from "@web/lib/window-chrome";

const KEY = "tbai:desktopLayout";

beforeEach(() => {
  localStorage.removeItem(KEY);
  useDesktopLayout.setState({
    rightPanelVisible: false,
    rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
    terminalVisible: false,
  });
});

describe("right-panel device-local persistence", () => {
  it("restores rightPanelVisible and rightPanelWidth on rehydrate", async () => {
    useDesktopLayout.setState({ rightPanelVisible: true, rightPanelWidth: 460 });
    const written = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    expect(written.state.rightPanelVisible).toBe(true);
    expect(written.state.rightPanelWidth).toBe(460);
    expect(written.state).not.toHaveProperty("terminalVisible");

    // Simulate a reload: reset in-memory state (which would rewrite storage),
    // restore the previous persisted payload, then rehydrate from it.
    useDesktopLayout.setState({
      rightPanelVisible: false,
      rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
    });
    localStorage.setItem(KEY, JSON.stringify(written));
    await act(async () => {
      await useDesktopLayout.persist.rehydrate();
    });
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(true);
    expect(useDesktopLayout.getState().rightPanelWidth).toBe(460);
    expect(useDesktopLayout.getState().terminalVisible).toBe(false);
    expect(useDesktopLayout.getState()).not.toHaveProperty("selectedTool");
  });
});
