/**
 * Context strip presentation: project tabs + one Chats entry, active state,
 * click routing and no window-drag region on interactive controls.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ContextTabsView } from "@web/features/workspace/components/ContextTabs";

let container: HTMLDivElement | null = null;
let root: Root | null = null;

function render(element: React.ReactElement): HTMLDivElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(element));
  return container;
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe("ContextTabsView", () => {
  it("renders Chats plus one tab per project and marks the selected context", () => {
    const el = render(
      <ContextTabsView
        projects={[
          { id: "a", label: "Alpha" },
          { id: "b", label: "Beta" },
        ]}
        selectedFolderId="b"
        onSelectProject={() => {}}
        onSelectChats={() => {}}
      />,
    );
    const tabs = [...el.querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Chats", "Alpha", "Beta"]);
    expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual([
      "false",
      "false",
      "true",
    ]);
  });

  it("marks Chats selected when no project is selected", () => {
    const el = render(
      <ContextTabsView
        projects={[{ id: "a", label: "Alpha" }]}
        selectedFolderId={null}
        onSelectProject={() => {}}
        onSelectChats={() => {}}
      />,
    );
    const chats = el.querySelector<HTMLElement>('[role="tab"]')!;
    expect(chats.getAttribute("aria-selected")).toBe("true");
  });

  it("routes clicks and never carries a window-drag region", () => {
    const calls: string[] = [];
    const el = render(
      <ContextTabsView
        projects={[{ id: "a", label: "Alpha" }]}
        selectedFolderId={null}
        onSelectProject={(id) => calls.push(`project:${id}`)}
        onSelectChats={() => calls.push("chats")}
      />,
    );
    const tabs = [...el.querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(el.querySelectorAll("[data-tauri-drag-region]").length).toBe(0);
    act(() => tabs[0]!.click());
    act(() => tabs[1]!.click());
    expect(calls).toEqual(["chats", "project:a"]);
  });
});
