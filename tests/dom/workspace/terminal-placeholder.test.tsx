/**
 * R2 closeout: terminal placeholder docked under the chat column, toggled by
 * Ctrl/Cmd+J (Tauri-gated) and the status-bar quick action. Transient UI only
 * (never persisted; real PTY is R8's gate).
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const { MemoryRouter } = await import("react-router");
const { TerminalPlaceholder } = await import(
  "@web/features/workspace/components/TerminalPlaceholder"
);
const { ChromeShortcuts } = await import("@web/components/ChromeShortcuts");
const { StatusBarQuickActions } = await import("@web/components/StatusBarQuickActions");
const { useDesktopLayout } = await import("@web/features/desktop/state/desktopLayout");

let container: HTMLDivElement | null = null;
let root: Root | null = null;

function render() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      <MemoryRouter initialEntries={["/chat/conv-1"]}>
        <ChromeShortcuts />
        <StatusBarQuickActions />
        <main className="flex min-h-0 flex-1 flex-col">
          <div data-testid="chat-column" className="min-h-0 flex-1" />
          <TerminalPlaceholder />
        </main>
      </MemoryRouter>,
    ),
  );
  return container;
}

beforeEach(() => {
  // ChromeShortcuts is Tauri-gated by design; set the marker so real key
  // presses reach the handler (same pattern as chrome-shortcuts.test.tsx).
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  useDesktopLayout.setState({ terminalVisible: false });
});

afterEach(() => {
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  useDesktopLayout.setState({ terminalVisible: false });
});

describe("terminal placeholder", () => {
  it("toggles via Ctrl+J and docks under the chat column", () => {
    const el = render();
    expect(el.querySelector('[data-testid="terminal-placeholder"]')).toBeNull();

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "j", ctrlKey: true, bubbles: true }),
      );
    });
    const placeholder = el.querySelector<HTMLElement>('[data-testid="terminal-placeholder"]')!;
    expect(placeholder).not.toBeNull();
    expect(useDesktopLayout.getState().terminalVisible).toBe(true);
    // Sibling after the chat column inside <main>, not inside it or Dockview.
    expect(placeholder.parentElement!.tagName).toBe("MAIN");
    expect(placeholder.previousElementSibling!.getAttribute("data-testid")).toBe("chat-column");

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "j", ctrlKey: true, bubbles: true }),
      );
    });
    expect(el.querySelector('[data-testid="terminal-placeholder"]')).toBeNull();
  });

  it("toggles via the status-bar quick action and is never persisted", () => {
    const el = render();
    const trigger = el.querySelector<HTMLElement>('[aria-label="Quick actions"]')!;
    expect(trigger).not.toBeNull();
    act(() => {
      trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
      el.textContent?.includes("Toggle terminal"),
    );
    expect(item).toBeDefined();
    act(() => item!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(useDesktopLayout.getState().terminalVisible).toBe(true);
    expect(el.querySelector('[data-testid="terminal-placeholder"]')).not.toBeNull();

    // Not in the persisted projection.
    const persisted = JSON.parse(localStorage.getItem("tbai:desktopLayout") ?? "{}");
    expect(persisted.state).not.toHaveProperty("terminalVisible");
  });
});
