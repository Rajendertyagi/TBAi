/**
 * The React (TSX/JSX) Artifact preview (P4b-2) through the real component,
 * store, sandbox hook and harness builder.
 *
 * The source resolver and `fetch` are faked - a real resolver reads the
 * conversation API and a real backend compiles. Everything between them is
 * real: the surface, the async state machine, the abort wiring and the
 * parameterized harness.
 *
 * Proven here:
 *  - the manifest is fetched once and the import map is absolute;
 *  - a version switch, Reload and unmount each abort the in-flight compile,
 *    and an aborted answer is never rendered;
 *  - the previous iframe document stays mounted while the next version
 *    compiles (no flash), and the same iframe node is reused;
 *  - a STREAMING TSX source is never sent to the compiler and never replaces
 *    the mounted document; the same fence compiles once it is final;
 *  - a structured compile error renders in the auto-opened drawer and is
 *    cleared when the version changes;
 *  - the Tailwind global is injected only for TSX/JSX or Tailwind-bearing
 *    HTML (plain HTML never even fetches the manifest);
 *  - the Blob URL is created inside the bootstrap (never by the parent), and
 *    Open in window opens the assembled harness - not raw TSX.
 *
 * LIMIT: happy-dom parses srcdoc but does not execute iframe scripts, so the
 * bootstrap is asserted as source. Real execution under the packaged CSP is
 * the P4b-3 packaged gate.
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
import {
  resetPreviewLibsManifestForTests,
  type PreviewLibsManifest,
} from "@web/features/right-panel/artifact/previewRuntime";

const { ArtifactSurface } = await import(
  "@web/features/right-panel/components/ArtifactSurface.tsx"
);

const MANIFEST: PreviewLibsManifest = {
  version: 1,
  modules: {
    react: "react-abc.js",
    "react-dom/client": "react-dom-client-def.js",
    "react/jsx-runtime": "react-jsx-runtime-ghi.js",
  },
  globals: { "@tailwindcss/browser": "tailwindcss-browser-jkl.js" },
  files: [
    "react-abc.js",
    "react-dom-client-def.js",
    "react-jsx-runtime-ghi.js",
    "tailwindcss-browser-jkl.js",
  ],
};

const SCOPE = { kind: "conversation", conversationId: "conv-1" } as const;
const SCOPE_KEY = "conversation:conv-1";

const VERSIONS = [
  { conversationId: "conv-1", messageId: "msg-1", partId: "0:0" },
  { conversationId: "conv-1", messageId: "msg-1", partId: "0:1" },
];
const SOURCE_ONE = "const App = () => <p>first version</p>;";
const SOURCE_TWO = "const App = () => <p>second version</p>;";

const mounted: Array<{ root: Root; container: HTMLElement }> = [];
const restores: Array<() => void> = [];

/* ── fetch stub: manifest + programmable transpile answers ─────────────── */

interface TranspileCall {
  code: string;
  language: string | undefined;
  signal: AbortSignal | undefined;
  aborted: boolean;
}

type TranspileAnswer =
  | { kind: "ok"; code: string; exports: string[] }
  | { kind: "error"; status: number; error: unknown }
  | { kind: "hang" };

let manifestCalls = 0;
let transpileCalls: TranspileCall[] = [];
const pendingCompiles: Array<{ resolve: (response: Response) => void }> = [];
const answers = new Map<string, TranspileAnswer>();

function installFetch(): void {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/workbench/preview-libs/manifest.json")) {
      manifestCalls += 1;
      return new Response(JSON.stringify(MANIFEST), { status: 200 });
    }
    if (url.endsWith("/api/workbench/artifacts/transpile")) {
      const body = JSON.parse(String(init?.body)) as { code: string; language?: string };
      const call: TranspileCall = {
        code: body.code,
        language: body.language,
        signal: init?.signal ?? undefined,
        aborted: false,
      };
      transpileCalls.push(call);
      let settle!: { resolve: (response: Response) => void; reject: (error: unknown) => void };
      const gate = new Promise<Response>((resolve, reject) => {
        settle = { resolve, reject };
      });
      pendingCompiles.push(settle);
      call.signal?.addEventListener("abort", () => {
        call.aborted = true;
        settle.reject(new DOMException("Aborted", "AbortError"));
      });
      const answer: TranspileAnswer = answers.get(call.code) ?? {
        kind: "ok",
        code: `export default function App() { return ${JSON.stringify(`rendered:${call.code}`)}; }`,
        exports: ["default"],
      };
      if (answer.kind === "ok") {
        queueMicrotask(() =>
          settle.resolve(
            new Response(JSON.stringify({ code: answer.code, exports: answer.exports }), {
              status: 200,
            }),
          ),
        );
      } else if (answer.kind === "error") {
        queueMicrotask(() =>
          settle.resolve(new Response(JSON.stringify(answer.error), { status: answer.status })),
        );
      }
      // "hang" is settled by the test.
      return gate;
    }
    // Anything else a mounted store might ask for fails like an offline API.
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
  }) as typeof fetch;
  restores.push(() => {
    globalThis.fetch = original;
  });
}

/** Resolve a hanging transpile request by index. */
async function settleCompile(index: number, body: unknown, status = 200): Promise<void> {
  await act(async () => {
    pendingCompiles[index]!.resolve(new Response(JSON.stringify(body), { status }));
    await Promise.resolve();
    await Promise.resolve();
  });
}

/* ── mounting helpers ───────────────────────────────────────────────────── */

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
  while (restores.length > 0) restores.pop()!();
  resetPreviewLibsManifestForTests();
  manifestCalls = 0;
  transpileCalls = [];
  pendingCompiles.length = 0;
  answers.clear();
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
    versions: [VERSIONS[0]!],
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

/** Select a version exactly as the toolbar switcher does (through the store). */
async function selectVersion(index: number): Promise<void> {
  const state = useRightPanelStore.getState();
  const bucket = state.scopes[SCOPE_KEY]!;
  const tab = bucket.tabs.find((entry) => entry.id === bucket.activeTabId)!;
  await act(async () => {
    state.selectArtifactVersion(SCOPE, tab.id, index);
  });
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

/** Resolve each part id to a fixed source/kind. */
function resolverFor(
  byPart: Record<string, { kind: "tsx" | "jsx" | "html"; source: string }>,
): ArtifactSourceResolver {
  return async (ref) => {
    const entry = byPart[ref.partId];
    if (!entry) return { status: "unavailable", reason: "fence_out_of_range" };
    return {
      status: "ok",
      kind: entry.kind,
      language: entry.kind,
      source: entry.source,
    } satisfies ArtifactSourceResult;
  };
}

function iframeOf(container: HTMLElement): HTMLIFrameElement | null {
  return container.querySelector<HTMLIFrameElement>('[data-testid="artifact-sandbox-iframe"]');
}

function srcdocOf(container: HTMLElement): string {
  return iframeOf(container)?.getAttribute("srcdoc") ?? "";
}

function click(container: HTMLElement, selector: string): void {
  act(() => {
    container
      .querySelector<HTMLElement>(selector)!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

/** One artifact, two versions, the second selected on request. */
async function renderTsx(options: { selected?: number; tab?: Partial<ArtifactTabRecord> } = {}) {
  installFetch();
  const tab = makeTab({
    versions: VERSIONS,
    selectedVersionIndex: options.selected ?? 0,
    ...options.tab,
  });
  seed([tab]);
  const entry = await mount(
    <SurfaceById
      tabId={tab.id}
      resolveSource={resolverFor({
        "0:0": { kind: "tsx", source: SOURCE_ONE },
        "0:1": { kind: "tsx", source: SOURCE_TWO },
      })}
    />,
  );
  return { ...entry, tab };
}

/* ── the tests ──────────────────────────────────────────────────────────── */

describe("React artifact sandbox", () => {
  it("fetches the manifest once and builds an absolute import map", async () => {
    answers.set(SOURCE_ONE, {
      kind: "ok",
      code: 'export default function App() { return "one"; }',
      exports: ["default"],
    });
    const { container } = await renderTsx();
    expect(await waitFor(() => srcdocOf(container).includes("importmap"))).toBe(true);

    const srcdoc = srcdocOf(container);
    const origin = window.location.origin;
    expect(srcdoc).toContain(`${origin}/api/workbench/preview-libs/react-abc.js`);
    expect(srcdoc).toContain(`${origin}/api/workbench/preview-libs/react-dom-client-def.js`);
    // Tailwind is a global script, never an import-map entry.
    const importMap = /<script type="importmap">([\s\S]*?)<\/script>/.exec(srcdoc)![1]!;
    expect(JSON.parse(importMap).imports).not.toHaveProperty("@tailwindcss/browser");
    expect(srcdoc).toContain(`${origin}/api/workbench/preview-libs/tailwindcss-browser-jkl.js`);
    expect(manifestCalls).toBe(1);

    // A second artifact reuses the cached manifest: still one fetch.
    await mount(
      <SurfaceById
        tabId="artifact:test-a"
        resolveSource={resolverFor({ "0:0": { kind: "tsx", source: SOURCE_ONE } })}
      />,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(manifestCalls).toBe(1);
  });

  it("aborts the in-flight compile on a version switch and never renders its answer", async () => {
    answers.set(SOURCE_ONE, { kind: "hang" });
    answers.set(SOURCE_TWO, {
      kind: "ok",
      code: 'export default function App() { return "second"; }',
      exports: ["default"],
    });
    const { container } = await renderTsx();
    expect(await waitFor(() => transpileCalls.length === 1)).toBe(true);

    await selectVersion(1);
    expect(await waitFor(() => transpileCalls.length === 2)).toBe(true);
    expect(transpileCalls[0]!.aborted).toBe(true);

    // The abandoned answer arrives late; it must not render.
    await settleCompile(0, {
      code: 'export default function App() { return "stale"; }',
      exports: ["default"],
    });
    expect(await waitFor(() => srcdocOf(container).includes("second"))).toBe(true);
    expect(srcdocOf(container)).not.toContain("stale");
    expect(transpileCalls[1]!.signal?.aborted).toBe(false);
  });

  it("keeps the previous iframe document mounted while the next version compiles", async () => {
    answers.set(SOURCE_ONE, {
      kind: "ok",
      code: 'export default function App() { return "first"; }',
      exports: ["default"],
    });
    answers.set(SOURCE_TWO, { kind: "hang" });
    const { container } = await renderTsx();
    expect(await waitFor(() => srcdocOf(container).includes("first"))).toBe(true);
    const iframe = iframeOf(container)!;

    await selectVersion(1);
    expect(await waitFor(() => transpileCalls.length === 2)).toBe(true);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    // No flash: the same node still shows the previous document, no loading card.
    expect(iframeOf(container)).toBe(iframe);
    expect(srcdocOf(container)).toContain("first");
    expect(container.querySelector('[data-testid="artifact-loading"]')).toBeNull();

    await settleCompile(1, {
      code: 'export default function App() { return "second"; }',
      exports: ["default"],
    });
    expect(await waitFor(() => srcdocOf(container).includes("second"))).toBe(true);
    expect(iframeOf(container)).toBe(iframe);
  });

  it("never compiles a streaming TSX source, and only swaps the document when it is final", async () => {
    answers.set(SOURCE_ONE, {
      kind: "ok",
      code: "// MARKER_ONE\nexport default function App() { return null; }",
      exports: ["default"],
    });
    answers.set(SOURCE_TWO, {
      kind: "ok",
      code: "// MARKER_TWO\nexport default function App() { return null; }",
      exports: ["default"],
    });
    installFetch();
    const tab = makeTab();
    seed([tab]);
    const resolver =
      (source: string, streaming: boolean): ArtifactSourceResolver =>
      async () => ({
        status: "ok",
        kind: "tsx",
        language: "tsx",
        source,
        ...(streaming ? { streaming: true } : {}),
      });
    const settle = async (): Promise<void> => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    };

    const { root, container } = await mount(
      <SurfaceById tabId={tab.id} resolveSource={resolver(SOURCE_ONE, true)} />,
    );
    await settle();
    // A running fence is a prefix, not a source: nothing reaches the compiler
    // and no sandbox document is built.
    expect(transpileCalls).toHaveLength(0);
    expect(iframeOf(container)).toBeNull();

    // The SAME text, now final: the fence settled, so it compiles exactly once.
    await act(async () => {
      root.render(<SurfaceById tabId={tab.id} resolveSource={resolver(SOURCE_ONE, false)} />);
    });
    expect(await waitFor(() => transpileCalls.length === 1)).toBe(true);
    expect(transpileCalls[0]!.code).toBe(SOURCE_ONE);
    expect(await waitFor(() => srcdocOf(container).includes("MARKER_ONE"))).toBe(true);
    const mountedSrc = srcdocOf(container);
    const iframe = iframeOf(container)!;

    // A newer STREAMING version neither aborts the mounted compile nor swaps
    // the document: the previous iframe keeps running.
    await act(async () => {
      root.render(<SurfaceById tabId={tab.id} resolveSource={resolver(SOURCE_TWO, true)} />);
    });
    await settle();
    expect(transpileCalls).toHaveLength(1);
    expect(transpileCalls[0]!.aborted).toBe(false);
    expect(iframeOf(container)).toBe(iframe);
    expect(srcdocOf(container)).toBe(mountedSrc);

    // Its final form compiles, and only then replaces the document.
    await act(async () => {
      root.render(<SurfaceById tabId={tab.id} resolveSource={resolver(SOURCE_TWO, false)} />);
    });
    expect(await waitFor(() => transpileCalls.length === 2)).toBe(true);
    expect(transpileCalls[1]!.code).toBe(SOURCE_TWO);
    expect(await waitFor(() => srcdocOf(container).includes("MARKER_TWO"))).toBe(true);
    expect(srcdocOf(container)).not.toContain("MARKER_ONE");
    expect(iframeOf(container)).toBe(iframe);
  });

  it("aborts on Reload and on unmount", async () => {
    answers.set(SOURCE_ONE, { kind: "hang" });
    const { container, root } = await renderTsx();
    expect(await waitFor(() => transpileCalls.length === 1)).toBe(true);

    click(container, '[data-testid="artifact-action-reload"]');
    expect(await waitFor(() => transpileCalls.length === 2)).toBe(true);
    expect(transpileCalls[0]!.aborted).toBe(true);

    act(() => root.unmount());
    expect(transpileCalls[1]!.aborted).toBe(true);
    const index = mounted.findIndex((entry) => entry.root === root);
    if (index >= 0) mounted.splice(index, 1);
  });

  it("renders a structured compile error in the drawer and clears it on a switch", async () => {
    answers.set(SOURCE_ONE, {
      kind: "error",
      status: 400,
      error: { kind: "syntax", message: "Unexpected token", line: 3, column: 7 },
    });
    answers.set(SOURCE_TWO, { kind: "hang" });
    const { container } = await renderTsx();

    expect(
      await waitFor(
        () => container.querySelector('[data-testid="artifact-compile-error"]') !== null,
      ),
    ).toBe(true);
    // The drawer opens itself: an unseen error is indistinguishable from blank.
    expect(container.querySelector('[data-testid="artifact-console"]')).not.toBeNull();
    const block = container.querySelector<HTMLElement>('[data-testid="artifact-compile-error"]')!;
    expect(block.dataset.kind).toBe("syntax");
    expect(block.textContent).toContain("Unexpected token");
    expect(block.textContent).toContain("Line 3, column 7");
    // The error already explains the empty drawer; the empty copy would
    // contradict it.
    expect(container.querySelector('[data-testid="artifact-console-empty"]')).toBeNull();

    await selectVersion(1);
    expect(await waitFor(() => transpileCalls.length === 2)).toBe(true);
    // Cleared for the new attempt; the drawer reports the compile instead.
    expect(container.querySelector('[data-testid="artifact-compile-error"]')).toBeNull();
    expect(container.querySelector('[data-testid="artifact-console-compiling"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="artifact-console-empty"]')).toBeNull();
  });

  it("creates the Blob URL inside the bootstrap, never in the parent", async () => {
    answers.set(SOURCE_ONE, {
      kind: "ok",
      code: 'export default function App() { return "x"; }',
      exports: ["default"],
    });
    const parentBlobs: string[] = [];
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = ((blob: Blob | MediaSource) => {
      parentBlobs.push(blob.constructor.name);
      return "blob:parent";
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL;
    restores.push(() => {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    });

    const { container } = await renderTsx();
    expect(await waitFor(() => srcdocOf(container).includes("var CODE ="))).toBe(true);
    // Compiling a preview creates no object URL in the parent window.
    expect(parentBlobs).toEqual([]);

    const srcdoc = srcdocOf(container);
    const bootstrapAt = srcdoc.indexOf('<script type="module">');
    const bootstrap = srcdoc.slice(bootstrapAt, srcdoc.indexOf("</script>", bootstrapAt));
    expect(bootstrap).toContain("URL.createObjectURL(");
    expect(bootstrap).toContain("URL.revokeObjectURL(url)");
    expect(srcdoc.indexOf("URL.createObjectURL")).toBeGreaterThan(bootstrapAt);
    expect(srcdoc.split("URL.createObjectURL").length - 1).toBe(1);
  });

  it("opens the assembled harness in a severed window, not raw TSX", async () => {
    answers.set(SOURCE_ONE, {
      kind: "ok",
      code: 'export default function App() { return "opened"; }',
      exports: ["default"],
    });
    const blobs: Blob[] = [];
    const fakeWindow = { opener: {} as WindowProxy | null };
    const originalOpen = window.open;
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    window.open = ((_url?: string | URL) => fakeWindow as Window) as typeof window.open;
    URL.createObjectURL = ((blob: Blob | MediaSource) => {
      blobs.push(blob as Blob);
      return "blob:harness";
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL;
    restores.push(() => {
      window.open = originalOpen;
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    });

    const { container } = await renderTsx();
    expect(await waitFor(() => srcdocOf(container).includes("var CODE ="))).toBe(true);
    click(container, '[data-testid="artifact-action-window"]');

    expect(blobs).toHaveLength(1);
    expect(blobs[0]!.type.startsWith("text/html")).toBe(true);
    const documentText = await blobs[0]!.text();
    expect(documentText).toBe(srcdocOf(container));
    expect(documentText.startsWith("<!doctype html>")).toBe(true);
    expect(documentText).toContain('<script type="importmap">');
    expect(fakeWindow.opener).toBeNull();
  });

  it("downloads the TSX source with its own extension", async () => {
    answers.set(SOURCE_ONE, {
      kind: "ok",
      code: 'export default function App() { return "d"; }',
      exports: ["default"],
    });
    const blobs: Blob[] = [];
    const downloads: string[] = [];
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const originalClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = ((blob: Blob | MediaSource) => {
      blobs.push(blob as Blob);
      return "blob:download";
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL;
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    };
    restores.push(() => {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
      HTMLAnchorElement.prototype.click = originalClick;
    });

    const { container } = await renderTsx();
    expect(await waitFor(() => srcdocOf(container).includes("var CODE ="))).toBe(true);
    click(container, '[data-testid="artifact-action-download"]');

    expect(downloads).toEqual(["artifact.tsx"]);
    expect(await blobs[0]!.text()).toBe(SOURCE_ONE);
  });

  it("adds Tailwind to Tailwind-bearing HTML only, and fetches nothing for plain HTML", async () => {
    installFetch();
    const tab = makeTab();
    seed([tab]);

    const { container } = await mount(
      <SurfaceById
        tabId={tab.id}
        resolveSource={resolverFor({ "0:0": { kind: "html", source: "<p>plain</p>" } })}
      />,
    );
    expect(await waitFor(() => srcdocOf(container).includes("<p>plain</p>"))).toBe(true);
    // Plain HTML is never cluttered - and never even asks for the manifest.
    expect(srcdocOf(container)).not.toContain("tailwindcss");
    expect(manifestCalls).toBe(0);

    const tailwindTab = makeTab({ id: "artifact:test-b" });
    seed([tailwindTab]);
    const second = await mount(
      <SurfaceById
        tabId={tailwindTab.id}
        resolveSource={resolverFor({
          "0:0": { kind: "html", source: '<div class="flex items-center gap-2 p-4">x</div>' },
        })}
      />,
    );
    expect(
      await waitFor(() => srcdocOf(second.container).includes("tailwindcss-browser-jkl.js")),
    ).toBe(true);
    expect(manifestCalls).toBe(1);
  });
});
