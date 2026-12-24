/**
 * Context strip presentation: project tabs + one Chats entry, active state,
 * close/reopen affordances, retry state, click routing and no window-drag
 * region on interactive controls.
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

const noop = () => {};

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
        dismissedProjects={[]}
        selectedFolderId="b"
        folderError={false}
        pendingProjectId={null}
        metadataError={false}
        onSelectProject={noop}
        onSelectChats={noop}
        onCloseProject={noop}
        onReopenProject={noop}
        onRetryFolders={noop}
        onRetryMetadata={noop}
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
        dismissedProjects={[]}
        selectedFolderId={null}
        folderError={false}
        pendingProjectId={null}
        metadataError={false}
        onSelectProject={noop}
        onSelectChats={noop}
        onCloseProject={noop}
        onReopenProject={noop}
        onRetryFolders={noop}
        onRetryMetadata={noop}
      />,
    );
    expect(el.querySelector<HTMLElement>('[role="tab"]')!.getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("routes selection, close and reopen without a window-drag region", () => {
    const calls: string[] = [];
    const el = render(
      <ContextTabsView
        projects={[{ id: "a", label: "Alpha" }]}
        dismissedProjects={[{ id: "b", label: "Beta" }]}
        selectedFolderId={null}
        folderError={false}
        pendingProjectId={null}
        metadataError={false}
        onSelectProject={(id) => calls.push(`project:${id}`)}
        onSelectChats={() => calls.push("chats")}
        onCloseProject={(id) => calls.push(`close:${id}`)}
        onReopenProject={(id) => calls.push(`reopen:${id}`)}
        onRetryFolders={noop}
        onRetryMetadata={noop}
      />,
    );
    expect(el.querySelectorAll("[data-tauri-drag-region]").length).toBe(0);
    const tabs = [...el.querySelectorAll<HTMLElement>('[role="tab"]')];
    act(() => tabs[0]!.click());
    act(() => tabs[1]!.click());
    act(() => el.querySelector<HTMLElement>('[aria-label="Hide Alpha tab"]')!.click());
    expect(calls).toEqual(["chats", "project:a", "close:a"]);
    // A dismissed project has a reopen path (menu trigger); none exists otherwise.
    expect(el.querySelector('[aria-label="Reopen project tab"]')).not.toBeNull();
  });

  it("keeps the active project tab's close visible and reveals inactive ones on hover/focus", () => {
    const el = render(
      <ContextTabsView
        projects={[
          { id: "a", label: "Alpha" },
          { id: "b", label: "Beta" },
        ]}
        dismissedProjects={[]}
        selectedFolderId="a"
        folderError={false}
        pendingProjectId={null}
        metadataError={false}
        onSelectProject={noop}
        onSelectChats={noop}
        onCloseProject={noop}
        onReopenProject={noop}
        onRetryFolders={noop}
        onRetryMetadata={noop}
      />,
    );
    const closeA = el.querySelector<HTMLElement>('[aria-label="Hide Alpha tab"]')!;
    const closeB = el.querySelector<HTMLElement>('[aria-label="Hide Beta tab"]')!;
    // Active: always visible. Inactive: quiet until hover/focus.
    expect(closeA.className).toContain("opacity-100");
    expect(closeB.className).toContain("opacity-0");
    expect(closeB.className).toContain("group-hover:opacity-100");
    expect(closeB.className).toContain("focus-visible:opacity-100");
  });

  it("surfaces a folder-list failure with a retry instead of an empty strip", () => {
    let retried = 0;
    const el = render(
      <ContextTabsView
        projects={[]}
        dismissedProjects={[]}
        selectedFolderId={null}
        folderError={true}
        pendingProjectId={null}
        metadataError={false}
        onSelectProject={noop}
        onSelectChats={noop}
        onCloseProject={noop}
        onReopenProject={noop}
        onRetryFolders={() => retried++}
        onRetryMetadata={noop}
      />,
    );
    act(() => el.querySelector<HTMLElement>("button")!.click());
    // First button is Chats; the retry control is the error one.
    const retry = [...el.querySelectorAll<HTMLElement>("button")].find((button) =>
      button.textContent?.includes("Retry projects"),
    )!;
    act(() => retry.click());
    expect(retried).toBe(1);
  });

  it("surfaces a failed chat-metadata probe with a retry, without a second cache", () => {
    let retried = 0;
    const el = render(
      <ContextTabsView
        projects={[{ id: "a", label: "Alpha" }]}
        dismissedProjects={[]}
        selectedFolderId="a"
        folderError={false}
        pendingProjectId={null}
        metadataError={true}
        onSelectProject={noop}
        onSelectChats={noop}
        onCloseProject={noop}
        onReopenProject={noop}
        onRetryFolders={noop}
        onRetryMetadata={() => retried++}
      />,
    );
    const retry = [...el.querySelectorAll<HTMLElement>("button")].find((button) =>
      button.textContent?.includes("Retry chat metadata"),
    )!;
    expect(retry).toBeDefined();
    act(() => retry.click());
    expect(retried).toBe(1);
  });
});
