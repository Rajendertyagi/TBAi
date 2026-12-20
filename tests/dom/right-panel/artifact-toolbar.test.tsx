/**
 * Artifact toolbar actions (P4a-3) through the real component + store.
 *
 * The actions are proven against their real contract, with only the browser
 * capabilities they call stubbed: Copy writes the EXACT resolved source,
 * Download saves it as a standalone file with the kind's extension, Open in
 * window goes through a blob URL and severs the opener, Fullscreen targets the
 * shared preview pane, and actions with no real capability for a kind are
 * disabled with the reason in the title - not silently dead.
 */
import { afterEach, describe, expect, it, mock } from "bun:test";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ArtifactSourceResult } from "@web/features/right-panel/state/artifactSource";
import type { ArtifactSourceResolver } from "@web/features/right-panel/artifact/useArtifactSource";
import {
  useRightPanelStore,
  type ArtifactTabRecord,
} from "@web/features/right-panel/state/rightPanelStore";
import { rightPanelConfig } from "@web/features/right-panel/config";
import { resetPreviewLibsManifestForTests } from "@web/features/right-panel/artifact/previewRuntime";

// The Mermaid engine is faked (as in the renderer-registry suite): these tests
// prove the toolbar's target element, not the diagram engine.
mock.module("@streamdown/mermaid", () => ({
  mermaid: {
    name: "mermaid",
    type: "diagram",
    language: "mermaid",
    getMermaid: () => ({
      initialize: () => {},
      render: async () => ({ svg: "<svg/>" }),
    }),
  },
}));

const { ArtifactSurface } = await import(
  "@web/features/right-panel/components/ArtifactSurface.tsx"
);

const SCOPE = { kind: "conversation", conversationId: "conv-1" } as const;
const SCOPE_KEY = "conversation:conv-1";

const mounted: Array<{ root: Root; container: HTMLElement }> = [];
const restores: Array<() => void> = [];

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
  while (restores.length > 0) restores.pop()!();
  resetPreviewLibsManifestForTests();
});

async function waitFor(predicate: () => boolean, budgetMs = 15000): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
  return predicate();
}

async function mount(node: ReactNode): Promise<{ root: Root; container: HTMLElement }> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(node);
  });
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

function makeTab(overrides: Partial<ArtifactTabRecord> = {}): ArtifactTabRecord {
  return {
    id: "artifact:test-a",
    kind: "artifact",
    artifactId: "artifact:test-a",
    versions: [{ conversationId: "conv-1", messageId: "msg-1", partId: "0:0" }],
    selectedVersionIndex: 0,
    view: "preview",
    viewportPreset: "fit",
    ...overrides,
  };
}

function fixedResolver(result: ArtifactSourceResult): ArtifactSourceResolver {
  return async () => result;
}

function SurfaceById({
  tabId,
  resolveSource,
}: {
  tabId: string;
  resolveSource: ArtifactSourceResolver;
}) {
  const tab = useRightPanelStore((s) => {
    const found = s.scopes[SCOPE_KEY]?.tabs.find((entry) => entry.id === tabId);
    return found?.kind === "artifact" ? found : undefined;
  });
  return tab ? <ArtifactSurface tab={tab} scopeRef={SCOPE} resolveSource={resolveSource} /> : null;
}

async function renderArtifact(
  result: ArtifactSourceResult,
  overrides: Partial<ArtifactTabRecord> = {},
): Promise<{ root: Root; container: HTMLElement; tab: ArtifactTabRecord }> {
  const tab = makeTab(overrides);
  useRightPanelStore.setState({
    scopes: { [SCOPE_KEY]: { tabs: [tab], activeTabId: tab.id } },
    pinnedScopeRef: null,
  });
  const entry = await mount(<SurfaceById tabId={tab.id} resolveSource={fixedResolver(result)} />);
  return { ...entry, tab };
}

function action(container: HTMLElement, name: string): HTMLButtonElement {
  return container.querySelector<HTMLButtonElement>(`[data-testid="artifact-action-${name}"]`)!;
}

function click(container: HTMLElement, selector: string): void {
  act(() => {
    container
      .querySelector<HTMLElement>(selector)!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

/** Let the async action handlers settle. */
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** Replace a global for one test; the restore runs in afterEach. */
function stub<T extends object, K extends keyof T>(target: T, key: K, value: T[K]): void {
  const original = target[key];
  target[key] = value;
  restores.push(() => {
    target[key] = original;
  });
}

/**
 * Render one resolved source, click Fullscreen and report what the browser was
 * asked to fullscreen. Waits for the button to be ENABLED, so the assertion is
 * about a real action, not a disabled control.
 */
async function requestedFullscreen(
  result: ArtifactSourceResult,
): Promise<{ asked: Element[]; container: HTMLElement }> {
  const asked: Element[] = [];
  stub(HTMLElement.prototype, "requestFullscreen", function (this: HTMLElement) {
    asked.push(this);
    return Promise.resolve();
  });
  const { container } = await renderArtifact(result);
  expect(
    await waitFor(
      () =>
        container.querySelector<HTMLButtonElement>('[data-testid="artifact-action-fullscreen"]')
          ?.disabled === false,
    ),
  ).toBe(true);
  click(container, '[data-testid="artifact-action-fullscreen"]');
  await flush();
  return { asked, container };
}

describe("toolbar actions", () => {
  it("copies the exact resolved source and confirms it", async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          written.push(text);
        },
      },
    });
    restores.push(() => {
      delete (navigator as { clipboard?: unknown }).clipboard;
    });

    const source = "  <section>exact source</section>\n";
    const { container } = await renderArtifact({
      status: "ok",
      kind: "html",
      language: "html",
      source,
    });
    expect(await waitFor(() => action(container, "copy") !== null)).toBe(true);
    click(container, '[data-testid="artifact-action-copy"]');
    await flush();
    expect(written).toEqual([source]);
    expect(action(container, "copy").textContent).toContain(rightPanelConfig.copy.copied);
  }, 60000);

  it("downloads the exact source as a standalone file named by kind", async () => {
    const blobs: Blob[] = [];
    const revoked: string[] = [];
    stub(URL, "createObjectURL", (blob: Blob | MediaSource) => {
      blobs.push(blob as Blob);
      return "blob:artifact-download";
    });
    stub(URL, "revokeObjectURL", (url: string) => {
      revoked.push(url);
    });
    const clicked: Array<{ href: string | null; download: string }> = [];
    stub(HTMLAnchorElement.prototype, "click", function (this: HTMLAnchorElement) {
      clicked.push({ href: this.getAttribute("href"), download: this.download });
    });

    const source = "<h1>download me</h1>";
    const { container } = await renderArtifact({
      status: "ok",
      kind: "html",
      language: "html",
      source,
    });
    expect(await waitFor(() => action(container, "download") !== null)).toBe(true);
    click(container, '[data-testid="artifact-action-download"]');
    expect(clicked).toEqual([{ href: "blob:artifact-download", download: "artifact.html" }]);
    expect(await blobs[0]!.text()).toBe(source);
    // Revoked on the next task, after the download has been handed off.
    await waitFor(() => revoked.length === 1);
    expect(revoked).toEqual(["blob:artifact-download"]);
  }, 60000);

  it("opens the artifact in a separate window through a blob URL, severing the opener", async () => {
    const fakeWindow = { opener: {} as WindowProxy | null };
    let openedUrl: string | null = null;
    stub(window, "open", ((url?: string | URL) => {
      openedUrl = String(url);
      return fakeWindow as Window;
    }) as typeof window.open);
    stub(URL, "createObjectURL", () => "blob:artifact-window");
    stub(URL, "revokeObjectURL", () => {});

    const source = "<p>pop me out</p>";
    const { container } = await renderArtifact({
      status: "ok",
      kind: "svg",
      language: "svg",
      source,
    });
    expect(await waitFor(() => action(container, "window") !== null)).toBe(true);
    click(container, '[data-testid="artifact-action-window"]');
    await flush();
    expect(openedUrl).toBe("blob:artifact-window");
    expect(fakeWindow.opener).toBeNull();
  }, 60000);

  it("opens Tailwind-bearing HTML with its Tailwind runtime, not the raw source", async () => {
    const manifest = {
      version: 1,
      modules: { react: "react-abc.js" },
      globals: { "@tailwindcss/browser": "tailwindcss-browser-jkl.js" },
      files: ["react-abc.js", "tailwindcss-browser-jkl.js"],
    };
    stub(
      globalThis,
      "fetch",
      (async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify(manifest), { status: 200 })) as typeof fetch,
    );
    const opened: Array<{ opener: WindowProxy | null }> = [];
    stub(window, "open", (() => {
      const fakeWindow = { opener: {} as WindowProxy | null };
      opened.push(fakeWindow);
      return fakeWindow as Window;
    }) as typeof window.open);
    const blobs: Blob[] = [];
    stub(URL, "createObjectURL", (blob: Blob | MediaSource) => {
      blobs.push(blob as Blob);
      return "blob:tailwind-window";
    });
    stub(URL, "revokeObjectURL", () => {});

    const source = '<div class="flex items-center gap-2 p-4">styled</div>';
    const { container } = await renderArtifact({
      status: "ok",
      kind: "html",
      language: "html",
      source,
    });
    const srcdoc = () =>
      container
        .querySelector<HTMLIFrameElement>('[data-testid="artifact-sandbox-iframe"]')
        ?.getAttribute("srcdoc") ?? "";
    // The Tailwind runtime is injected once the manifest arrives.
    expect(await waitFor(() => srcdoc().includes("tailwindcss-browser-jkl.js"))).toBe(true);
    expect(await waitFor(() => action(container, "window")?.disabled === false)).toBe(true);
    click(container, '[data-testid="artifact-action-window"]');
    await flush();

    expect(opened).toHaveLength(1);
    expect(opened[0]!.opener).toBeNull();
    expect(blobs).toHaveLength(1);
    const documentText = await blobs[0]!.text();
    // The assembled document, not the raw source: it is what carries Tailwind.
    expect(documentText).toBe(srcdoc());
    expect(documentText).toContain("tailwindcss-browser-jkl.js");
    expect(documentText).toContain(source);
  }, 60000);

  it("asks the shared preview pane for fullscreen (HTML sandbox inside it)", async () => {
    const asked: Element[] = [];
    stub(HTMLElement.prototype, "requestFullscreen", function (this: HTMLElement) {
      asked.push(this);
      return Promise.resolve();
    });

    const { container } = await renderArtifact({
      status: "ok",
      kind: "html",
      language: "html",
      source: "<p>full</p>",
    });
    expect(await waitFor(() => action(container, "fullscreen") !== null)).toBe(true);
    click(container, '[data-testid="artifact-action-fullscreen"]');
    await flush();
    const target = container.querySelector('[data-testid="artifact-preview-pane"]');
    expect(asked).toEqual([target]);
    // The sandbox iframe stays inside the element that goes fullscreen.
    expect(target!.querySelector("iframe")).not.toBeNull();
  }, 60000);

  it("asks the shared preview pane for fullscreen for Markdown", async () => {
    const { asked, container } = await requestedFullscreen({
      status: "ok",
      kind: "markdown",
      language: "md",
      source: "# fullscreen me",
    });
    const target = container.querySelector('[data-testid="artifact-preview-pane"]');
    expect(target).not.toBeNull();
    expect(asked).toEqual([target]);
    // An enabled action is never a silent no-op: the element is real and mounted.
    expect((asked[0] as HTMLElement).isConnected).toBe(true);
  }, 60000);

  it("asks the shared preview pane for fullscreen for Mermaid", async () => {
    const { asked, container } = await requestedFullscreen({
      status: "ok",
      kind: "mermaid",
      language: "mermaid",
      source: "flowchart TD\n  A-->B",
    });
    const target = container.querySelector('[data-testid="artifact-preview-pane"]');
    expect(target).not.toBeNull();
    expect(asked).toEqual([target]);
    expect((asked[0] as HTMLElement).isConnected).toBe(true);
  }, 60000);

  it("disables Copy/Download while the source is streaming, and External always", async () => {
    const { container } = await renderArtifact({
      status: "ok",
      kind: "html",
      language: "html",
      source: "<p>still arriving</p>",
      streaming: true,
    });
    expect(await waitFor(() => action(container, "copy") !== null)).toBe(true);
    for (const name of ["copy", "download"]) {
      expect(action(container, name).disabled).toBe(true);
      expect(action(container, name).title).toBe(rightPanelConfig.copy.artifactStreaming);
    }
    // A srcDoc artifact has no URL, so External stays disabled with its reason.
    expect(action(container, "external").disabled).toBe(true);
    expect(action(container, "external").title).toBe(
      rightPanelConfig.copy.artifactExternalUnavailable,
    );
  }, 60000);

  it("disables Copy/Download while the source is unavailable", async () => {
    const { container } = await renderArtifact({
      status: "unavailable",
      reason: "fence_out_of_range",
    });
    expect(
      await waitFor(() => container.querySelector('[data-testid="artifact-unavailable"]') !== null),
    ).toBe(true);
    for (const name of ["copy", "download"]) {
      expect(action(container, name).disabled).toBe(true);
      expect(action(container, name).title).toBe(rightPanelConfig.copy.artifactSourceUnavailable);
    }
    expect(action(container, "external").disabled).toBe(true);
  }, 60000);

  it("disables sandbox-only actions for kinds the sandbox does not render", async () => {
    const { container } = await renderArtifact({
      status: "ok",
      kind: "markdown",
      language: "md",
      source: "# no sandbox",
    });
    expect(
      await waitFor(() => container.querySelector('[data-testid="artifact-markdown"] h1') !== null),
    ).toBe(true);
    expect(action(container, "reload").disabled).toBe(true);
    expect(action(container, "reload").title).toBe(rightPanelConfig.copy.artifactReloadUnavailable);
    expect(action(container, "console").disabled).toBe(true);
    expect(action(container, "console").title).toBe(
      rightPanelConfig.copy.artifactConsoleUnavailable,
    );
    expect(action(container, "window").disabled).toBe(true);
    expect(action(container, "window").title).toBe(
      rightPanelConfig.copy.artifactOpenWindowUnavailable,
    );
    // Copy and Download are real for every resolved source.
    expect(action(container, "copy").disabled).toBe(false);
    expect(action(container, "download").disabled).toBe(false);
  }, 60000);
});
