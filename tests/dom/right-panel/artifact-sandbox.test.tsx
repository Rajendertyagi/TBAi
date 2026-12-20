/**
 * Interactive Artifact sandbox (P4a-3) through the real component + store.
 *
 * The resolver is faked (a real one reads the conversation API); everything
 * else is real: the surface, the sandbox hook, the harness builder and the
 * bridge's validation/ring buffer.
 *
 * Proven here:
 *  - the iframe carries exactly the plan's sandbox tokens (never
 *    allow-same-origin / allow-top-navigation) and the artifact's script is in
 *    the srcdoc from the first render, with no enable step;
 *  - the SAME iframe node survives version and view switches (srcdoc updated
 *    in place), and Reload bumps the epoch with a fresh token;
 *  - the bridge accepts only the current iframe window + current token, never
 *    an origin string, and the log is capped;
 *  - an oversized source is refused with a visible note.
 *
 * LIMIT: happy-dom parses srcdoc but does not execute iframe scripts, so
 * "the script runs" is proven structurally here. Actual execution under the
 * packaged WebView2 CSP remains the open packaged gate.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ArtifactSourceResult } from "@web/features/right-panel/state/artifactSource";
import type { ArtifactSourceResolver } from "@web/features/right-panel/artifact/useArtifactSource";
import {
  useRightPanelStore,
  type ArtifactTabRecord,
} from "@web/features/right-panel/state/rightPanelStore";
import { ARTIFACT_SANDBOX } from "@web/features/right-panel/artifact/artifactHarness";
import {
  ARTIFACT_BRIDGE_MAX_ENTRIES,
  ARTIFACT_SRCDOC_MAX_CHARS,
} from "@web/features/right-panel/artifact/limits";

const { ArtifactSurface } = await import(
  "@web/features/right-panel/components/ArtifactSurface.tsx"
);

const SCOPE = { kind: "conversation", conversationId: "conv-1" } as const;
const SCOPE_KEY = "conversation:conv-1";

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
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
  const suffix = overrides.id ?? "a";
  return {
    id: `artifact:test-${suffix}`,
    kind: "artifact",
    artifactId: `artifact:test-${suffix}`,
    versions: [{ conversationId: "conv-1", messageId: "msg-1", partId: "0:0" }],
    selectedVersionIndex: 0,
    view: "preview",
    viewportPreset: "fit",
    ...overrides,
  };
}

function seed(tabs: ArtifactTabRecord[]): void {
  useRightPanelStore.setState({
    scopes: { [SCOPE_KEY]: { tabs, activeTabId: tabs[0]?.id ?? null } },
    pinnedScopeRef: null,
  });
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
  seed([tab]);
  const entry = await mount(<SurfaceById tabId={tab.id} resolveSource={fixedResolver(result)} />);
  return { ...entry, tab };
}

/** The sandbox iframe, or null before it mounts. */
function iframeOf(container: HTMLElement): HTMLIFrameElement | null {
  return container.querySelector<HTMLIFrameElement>('[data-testid="artifact-sandbox-iframe"]');
}

/** The current srcdoc text. */
function srcdocOf(container: HTMLElement): string {
  return iframeOf(container)?.getAttribute("srcdoc") ?? "";
}

/** The per-render bridge token embedded in the current srcdoc. */
function tokenOf(container: HTMLElement): string | null {
  return /var TOKEN = "([^"]+)"/.exec(srcdocOf(container))?.[1] ?? null;
}

/** Dispatch a window message event as the sandbox would. */
function post(
  container: HTMLElement,
  data: unknown,
  options: { source?: unknown; origin?: string } = {},
): void {
  const iframe = iframeOf(container)!;
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data,
        origin: options.origin ?? "null",
        source: (options.source === undefined
          ? iframe.contentWindow
          : options.source) as Window | null,
      }),
    );
  });
}

function click(container: HTMLElement, selector: string): void {
  act(() => {
    container
      .querySelector<HTMLElement>(selector)!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function consoleEntries(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[data-testid="artifact-console-entry"]')];
}

describe("sandbox contract", () => {
  it("renders the exact sandbox tokens and the artifact source", async () => {
    const { container } = await renderArtifact({
      status: "ok",
      kind: "html",
      language: "html",
      source: "<p>hello sandbox</p>",
    });
    expect(await waitFor(() => iframeOf(container) !== null)).toBe(true);
    const iframe = iframeOf(container)!;
    expect(iframe.getAttribute("sandbox")).toBe(ARTIFACT_SANDBOX);
    const tokens = iframe.getAttribute("sandbox")!.split(/\s+/);
    expect(tokens).toContain("allow-scripts");
    expect(tokens).not.toContain("allow-same-origin");
    expect(tokens).not.toContain("allow-top-navigation");
    expect(srcdocOf(container)).toContain("<p>hello sandbox</p>");
  }, 60000);

  it("puts an SVG artifact in the sandbox as a document holding it verbatim", async () => {
    const source = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4" /></svg>';
    const { container } = await renderArtifact({
      status: "ok",
      kind: "svg",
      language: "svg",
      source,
    });
    expect(await waitFor(() => iframeOf(container) !== null)).toBe(true);
    expect(srcdocOf(container)).toContain(`<body>${source}</body>`);
  }, 60000);

  it("runs the artifact's script immediately: it is in the srcdoc with no enable step", async () => {
    const script = "<script>window.__artifactRan = true;</script>";
    const { container } = await renderArtifact({
      status: "ok",
      kind: "html",
      language: "html",
      source: `${script}<p id="artifact">hi</p>`,
    });
    expect(await waitFor(() => iframeOf(container) !== null)).toBe(true);
    // The artifact's own script is present verbatim, not wrapped or deferred.
    expect(srcdocOf(container)).toContain(script);
    expect(iframeOf(container)!.getAttribute("sandbox")).toContain("allow-scripts");
    // Nothing in the UI gates execution behind a click.
    const labels = [...container.querySelectorAll("button")].map((b) => b.textContent ?? "");
    expect(labels.filter((label) => /enable|approve|run preview/i.test(label))).toEqual([]);
    expect(container.querySelector('[data-testid="artifact-enable"]')).toBeNull();
    // And the parent DOM never receives the source.
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).not.toContain("window.__artifactRan");
  }, 60000);

  it("is never rendered in the parent DOM through dangerouslySetInnerHTML", async () => {
    const { container } = await renderArtifact({
      status: "ok",
      kind: "html",
      language: "html",
      source: "<h1 id='injected'>injected heading</h1>",
    });
    expect(await waitFor(() => iframeOf(container) !== null)).toBe(true);
    expect(container.querySelector("#injected")).toBeNull();
  }, 60000);
});

describe("iframe reuse", () => {
  const versions = [
    { conversationId: "conv-1", messageId: "msg-1", partId: "0:0" },
    { conversationId: "conv-1", messageId: "msg-1", partId: "0:1" },
  ];
  const byPart: Record<string, string> = {
    "0:0": "<p>first version</p>",
    "0:1": "<p>second version</p>",
  };

  it("keeps the same iframe node across a version switch, updating srcdoc", async () => {
    const tab = makeTab({ versions, selectedVersionIndex: 0 });
    seed([tab]);
    // The second version stays pending until released, so the loading gap
    // between the versions is a committed render - the state a remount would
    // hide in.
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    const gatedResolver: ArtifactSourceResolver = async (ref) => {
      if (ref.partId === "0:1") await secondGate;
      return { status: "ok", kind: "html", language: "html", source: byPart[ref.partId] ?? "" };
    };
    const { container } = await mount(<SurfaceById tabId={tab.id} resolveSource={gatedResolver} />);
    expect(await waitFor(() => srcdocOf(container).includes("first version"))).toBe(true);
    const iframe = iframeOf(container)!;

    await act(async () => {
      useRightPanelStore.setState({
        scopes: {
          [SCOPE_KEY]: {
            tabs: [{ ...tab, selectedVersionIndex: 1 }],
            activeTabId: tab.id,
          },
        },
        pinnedScopeRef: null,
      });
    });
    // Loading the next version: the same iframe keeps the previous document.
    // (A remount would replace it with the loading card; give that a chance
    // to appear before asserting it did not.)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(container.querySelector('[data-testid="artifact-loading"]')).toBeNull();
    expect(iframeOf(container)).toBe(iframe);
    expect(srcdocOf(container)).toContain("first version");

    await act(async () => {
      releaseSecond();
      await secondGate;
    });
    expect(await waitFor(() => srcdocOf(container).includes("second version"))).toBe(true);
    expect(iframeOf(container)).toBe(iframe);
  }, 60000);

  it("keeps the same iframe node across view switches", async () => {
    const tab = makeTab();
    seed([tab]);
    const { container } = await mount(
      <SurfaceById
        tabId={tab.id}
        resolveSource={fixedResolver({
          status: "ok",
          kind: "html",
          language: "html",
          source: "<p>view switch</p>",
        })}
      />,
    );
    expect(await waitFor(() => srcdocOf(container).includes("view switch"))).toBe(true);
    const iframe = iframeOf(container)!;
    const srcdoc = srcdocOf(container);

    click(container, '[data-testid="artifact-view-toggle"] [data-view="code"]');
    expect(iframeOf(container)).toBe(iframe);
    expect(srcdocOf(container)).toBe(srcdoc);
    click(container, '[data-testid="artifact-view-toggle"] [data-view="preview"]');
    expect(iframeOf(container)).toBe(iframe);
    expect(srcdocOf(container)).toBe(srcdoc);
  }, 60000);

  it("bumps the epoch on Reload: same iframe, fresh token and srcdoc", async () => {
    const { container } = await renderArtifact({
      status: "ok",
      kind: "html",
      language: "html",
      source: "<p>reload me</p>",
    });
    expect(await waitFor(() => iframeOf(container) !== null)).toBe(true);
    const iframe = iframeOf(container)!;
    const before = srcdocOf(container);
    const tokenBefore = tokenOf(container)!;

    click(container, '[data-testid="artifact-action-reload"]');
    expect(await waitFor(() => tokenOf(container) !== tokenBefore)).toBe(true);
    expect(iframeOf(container)).toBe(iframe);
    expect(srcdocOf(container)).not.toBe(before);
    expect(srcdocOf(container)).toContain("<p>reload me</p>");
  }, 60000);
});

describe("console/error bridge", () => {
  it("accepts only the current iframe window and token - never an origin string", async () => {
    const { container } = await renderArtifact({
      status: "ok",
      kind: "html",
      language: "html",
      source: "<p>bridge</p>",
    });
    expect(await waitFor(() => iframeOf(container) !== null)).toBe(true);
    click(container, '[data-testid="artifact-action-console"]');
    const token = tokenOf(container)!;

    // Wrong source: the app window instead of the iframe's.
    post(
      container,
      { token, type: "console", payload: { level: "error", text: "wrong source" } },
      { source: window },
    );
    // Wrong token: a stale render.
    post(container, {
      token: "stale",
      type: "console",
      payload: { level: "error", text: "stale" },
    });
    // Wrong shape.
    post(container, { token, type: "console", payload: { level: "log", text: "bad level" } });
    expect(consoleEntries(container)).toHaveLength(0);

    // Right source + token; the origin is "null" and must not matter.
    post(
      container,
      { token, type: "console", payload: { level: "warn", text: "accepted" } },
      { origin: "null" },
    );
    post(container, { token, type: "error", payload: { text: "thrown", line: 3 } });
    const entries = consoleEntries(container);
    expect(entries.map((entry) => entry.textContent)).toEqual([
      expect.stringContaining("accepted"),
      expect.stringContaining("thrown"),
    ]);
    expect(entries.map((entry) => entry.getAttribute("data-type"))).toEqual(["console", "error"]);
  }, 60000);

  it("caps the log with a ring buffer and reports what it dropped", async () => {
    const { container } = await renderArtifact({
      status: "ok",
      kind: "html",
      language: "html",
      source: "<p>spam</p>",
    });
    expect(await waitFor(() => iframeOf(container) !== null)).toBe(true);
    click(container, '[data-testid="artifact-action-console"]');
    const token = tokenOf(container)!;
    const overflow = 30;
    const total = ARTIFACT_BRIDGE_MAX_ENTRIES + overflow;
    const iframe = iframeOf(container)!;
    act(() => {
      for (let index = 0; index < total; index++) {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: {
              token,
              type: "console",
              payload: { level: "error", text: `entry-${index}` },
            },
            source: iframe.contentWindow,
          }),
        );
      }
    });
    const entries = consoleEntries(container);
    expect(entries).toHaveLength(ARTIFACT_BRIDGE_MAX_ENTRIES);
    expect(entries[0]!.textContent).toContain(`entry-${overflow}`);
    expect(entries[entries.length - 1]!.textContent).toContain(`entry-${total - 1}`);
    expect(container.querySelector('[data-testid="artifact-console-dropped"]')!.textContent).toBe(
      `${overflow} earlier entries dropped.`,
    );
  }, 60000);

  it("keeps the console drawer readable in Code view without remounting the iframe", async () => {
    const { container } = await renderArtifact({
      status: "ok",
      kind: "html",
      language: "html",
      source: "<p>drawer</p>",
    });
    expect(await waitFor(() => iframeOf(container) !== null)).toBe(true);
    const iframe = iframeOf(container)!;
    click(container, '[data-testid="artifact-action-console"]');
    // Nothing has been logged yet, so the drawer says exactly that.
    expect(container.querySelector('[data-testid="artifact-console-empty"]')).not.toBeNull();
    const token = tokenOf(container)!;
    post(container, { token, type: "console", payload: { level: "warn", text: "kept" } });
    expect(container.querySelector('[data-testid="artifact-console-empty"]')).toBeNull();

    click(container, '[data-testid="artifact-view-toggle"] [data-view="code"]');
    // The iframe is hidden with the preview, not unmounted...
    expect(iframeOf(container)).toBe(iframe);
    expect(
      container.querySelector<HTMLElement>('[data-testid="artifact-preview-region"]')!.className,
    ).toContain("hidden");
    // ...and the drawer stays outside that hidden region, with its entry.
    const drawer = container.querySelector<HTMLElement>('[data-testid="artifact-console"]')!;
    expect(drawer).not.toBeNull();
    expect(drawer.closest("[hidden]")).toBeNull();
    expect(consoleEntries(container).map((entry) => entry.textContent)).toEqual([
      expect.stringContaining("kept"),
    ]);
  }, 60000);
});

describe("bounded source", () => {
  it("refuses an oversized source with a visible note and no iframe", async () => {
    const source = `<p>${"x".repeat(ARTIFACT_SRCDOC_MAX_CHARS)}</p>`;
    const { container } = await renderArtifact({
      status: "ok",
      kind: "html",
      language: "html",
      source,
    });
    expect(
      await waitFor(() => container.querySelector('[data-testid="artifact-oversized"]') !== null),
    ).toBe(true);
    const note = container.querySelector<HTMLElement>('[data-testid="artifact-oversized"]')!;
    expect(note.textContent).toContain(ARTIFACT_SRCDOC_MAX_CHARS.toLocaleString());
    expect(note.textContent).toContain("Code view still shows the exact source.");
    expect(iframeOf(container)).toBeNull();
  }, 60000);
});
