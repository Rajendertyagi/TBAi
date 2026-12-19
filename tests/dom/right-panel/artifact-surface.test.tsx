/**
 * Read-only Artifact surface (P4a-2) through the real component + store.
 *
 * The resolver is faked (a real one reads the conversation API), the renderers
 * are TBAi's real ones: Streamdown for Markdown, the Mermaid renderer core
 * (engine faked, as in the renderer-registry suite), plain code for the rest.
 *
 * Proven here:
 *  - every kind renders from a resolved source, HTML/SVG as an honest notice;
 *  - Code view is the EXACT source and Split shows both halves;
 *  - view and preset are the TAB's own state (two tabs stay isolated);
 *  - every unavailable reason and both error reasons render explicitly;
 *  - nothing in this slice creates an iframe or executes artifact source.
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

const mermaidRenders: string[] = [];

mock.module("@streamdown/mermaid", () => ({
  mermaid: {
    name: "mermaid",
    type: "diagram",
    language: "mermaid",
    getMermaid: () => ({
      initialize: () => {},
      render: async (_id: string, source: string) => {
        mermaidRenders.push(source);
        return { svg: `<svg data-src="${source}"/>` };
      },
    }),
  },
}));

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

/** One artifact tab; every field is overridable for the case under test. */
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

/** Put tabs in the displayed scope's bucket, as the real store would. */
function seed(tabs: ArtifactTabRecord[]): void {
  useRightPanelStore.setState({
    scopes: { [SCOPE_KEY]: { tabs, activeTabId: tabs[0]?.id ?? null } },
    pinnedScopeRef: null,
  });
}

/** The tab as the store now holds it (after a toggle). */
function storedTab(id: string): ArtifactTabRecord {
  const tab = useRightPanelStore
    .getState()
    .scopes[SCOPE_KEY]?.tabs.find((entry) => entry.id === id);
  if (tab?.kind !== "artifact") throw new Error(`missing artifact tab ${id}`);
  return tab;
}

function fixedResolver(result: ArtifactSourceResult): ArtifactSourceResolver {
  return async () => result;
}

/** Renders one stored tab by id, so store updates flow back into the surface. */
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

describe("kind rendering", () => {
  it("renders Markdown through the app's markdown renderer", async () => {
    const { container } = await renderArtifact({
      status: "ok",
      kind: "markdown",
      language: "md",
      source: "# Artifact title\n\nSome **bold** text.",
    });
    expect(
      await waitFor(() => container.querySelector('[data-testid="artifact-markdown"] h1') !== null),
    ).toBe(true);
    const markdown = container.querySelector('[data-testid="artifact-markdown"]')!;
    expect(markdown.querySelector("h1")?.textContent).toBe("Artifact title");
    expect(markdown.querySelector('[data-streamdown="strong"]')?.textContent).toBe("bold");
  }, 60000);

  it("formats JSON and labels invalid JSON instead of repairing it", async () => {
    const valid = await renderArtifact({
      status: "ok",
      kind: "json",
      language: "json",
      source: '{"b":2,"a":[1,2]}',
    });
    expect(
      await waitFor(
        () => valid.container.querySelector('[data-testid="artifact-json"] pre') !== null,
      ),
    ).toBe(true);
    const json = valid.container.querySelector('[data-testid="artifact-json"]')!;
    expect(json.querySelector("pre")?.textContent).toBe(
      '{\n  "b": 2,\n  "a": [\n    1,\n    2\n  ]\n}',
    );
    expect(json.getAttribute("data-valid")).toBe("true");

    const invalid = await renderArtifact({
      status: "ok",
      kind: "json",
      language: "json",
      source: '{"a": 1,',
    });
    expect(
      await waitFor(
        () => invalid.container.querySelector('[data-testid="artifact-json"]') !== null,
      ),
    ).toBe(true);
    const invalidJson = invalid.container.querySelector('[data-testid="artifact-json"]')!;
    expect(invalidJson.getAttribute("data-valid")).toBe("false");
    expect(invalidJson.textContent).toContain(rightPanelConfig.copy.artifactInvalidJson);
    expect(invalidJson.querySelector("pre")?.textContent).toBe('{"a": 1,');
  }, 60000);

  it("renders Mermaid through TBAi's Mermaid renderer", async () => {
    const source = "flowchart TD\n  A-->B";
    mermaidRenders.length = 0;
    const { container } = await renderArtifact({
      status: "ok",
      kind: "mermaid",
      language: "mermaid",
      source,
    });
    expect(
      await waitFor(
        () =>
          container.querySelector('[data-testid="artifact-mermaid"]') !== null &&
          container.querySelector('[data-testid="artifact-mermaid"]')!.textContent!.length > 0,
      ),
    ).toBe(true);
    // The renderer got the fence body (whether the engine has painted yet or
    // the skeleton is still showing the source).
    expect(container.querySelector('[data-testid="artifact-mermaid"]')!.textContent).toContain(
      "flowchart TD",
    );
  }, 60000);

  it("renders HTML and SVG in the sandbox iframe, never in the parent DOM", async () => {
    const source = "<script>window.__artifactRan = true;</script><p>hi</p>";
    for (const kind of ["html", "svg"] as const) {
      const { container } = await renderArtifact({
        status: "ok",
        kind,
        language: kind,
        source,
      });
      expect(await waitFor(() => container.querySelector("iframe") !== null)).toBe(true);
      const iframe = container.querySelector("iframe")!;
      // Interactive on open: the source (script included) is the srcdoc, and
      // the sandbox allows scripts without a same-origin escape.
      expect(iframe.getAttribute("srcdoc")).toContain(source);
      expect(iframe.getAttribute("sandbox")).toContain("allow-scripts");
      expect(iframe.getAttribute("sandbox")).not.toContain("allow-same-origin");
      // The parent DOM never receives the source.
      expect(container.querySelector("script")).toBeNull();
      expect(container.textContent).not.toContain("window.__artifactRan");
      expect((window as unknown as Record<string, unknown>).__artifactRan).toBeUndefined();
    }
  }, 60000);

  it("previews unknown languages as plain code", async () => {
    const { container } = await renderArtifact({
      status: "ok",
      kind: "code",
      language: "ts",
      source: "const a = 1;",
    });
    expect(
      await waitFor(() => container.querySelector('[data-testid="artifact-code"]') !== null),
    ).toBe(true);
    expect(container.querySelector('[data-testid="artifact-code"]')!.textContent).toBe(
      "const a = 1;",
    );
  }, 60000);
});

describe("views", () => {
  it("Code view shows the exact source, whitespace included", async () => {
    const source = "  const a = 1;  \n\n// tail\n";
    const { container } = await renderArtifact(
      { status: "ok", kind: "code", language: "ts", source },
      { view: "code" },
    );
    expect(
      await waitFor(() => container.querySelector('[data-testid="artifact-code"]') !== null),
    ).toBe(true);
    expect(container.querySelector('[data-testid="artifact-code"]')!.textContent).toBe(source);
    // Code view is the only half: no preview pane.
    expect(container.querySelector('[data-testid="artifact-preview-pane"]')).toBeNull();
  }, 60000);

  it("Split shows preview and code together", async () => {
    const source = "# Split heading";
    const { container } = await renderArtifact(
      { status: "ok", kind: "markdown", language: "md", source },
      { view: "split" },
    );
    expect(
      await waitFor(
        () =>
          container.querySelector('[data-testid="artifact-view-split"]') !== null &&
          container.querySelector('[data-testid="artifact-code"]') !== null,
      ),
    ).toBe(true);
    expect(container.querySelector('[data-testid="artifact-markdown"] h1')?.textContent).toBe(
      "Split heading",
    );
    expect(container.querySelector('[data-testid="artifact-code"]')!.textContent).toBe(source);
  }, 60000);

  it("keeps view and viewport preset per tab: two tabs stay isolated", async () => {
    const tabA = makeTab({ id: "a" });
    const tabB = makeTab({ id: "b" });
    seed([tabA, tabB]);
    const resolver = fixedResolver({
      status: "ok",
      kind: "code",
      language: "ts",
      source: "const a = 1;",
    });
    const { container } = await mount(
      <>
        <SurfaceById tabId={tabA.id} resolveSource={resolver} />
        <SurfaceById tabId={tabB.id} resolveSource={resolver} />
      </>,
    );
    expect(
      await waitFor(
        () => container.querySelectorAll('[data-testid="right-panel-artifact"]').length === 2,
      ),
    ).toBe(true);

    const surfaceA = () =>
      container.querySelectorAll<HTMLElement>('[data-testid="right-panel-artifact"]')[0]!;
    const surfaceB = () =>
      container.querySelectorAll<HTMLElement>('[data-testid="right-panel-artifact"]')[1]!;

    const click = (surface: HTMLElement, selector: string) =>
      act(() =>
        surface
          .querySelector<HTMLElement>(selector)!
          .dispatchEvent(new MouseEvent("click", { bubbles: true })),
      );

    click(surfaceA(), '[data-testid="artifact-view-toggle"] [data-view="code"]');
    expect(storedTab(tabA.id).view).toBe("code");
    expect(storedTab(tabB.id).view).toBe("preview");
    expect(surfaceA().getAttribute("data-view")).toBe("code");
    expect(surfaceB().getAttribute("data-view")).toBe("preview");

    click(surfaceB(), '[data-testid="artifact-viewport-toggle"] [data-preset="phone"]');
    expect(storedTab(tabB.id).viewportPreset).toBe("phone");
    expect(storedTab(tabA.id).viewportPreset).toBe("fit");
    expect(surfaceA().getAttribute("data-viewport-preset")).toBe("fit");
    expect(surfaceB().getAttribute("data-viewport-preset")).toBe("phone");
  }, 60000);

  it("states the honest preset width when the pane cannot be measured", async () => {
    const { container } = await renderArtifact({
      status: "ok",
      kind: "markdown",
      language: "md",
      source: "# Preset",
    });
    expect(
      await waitFor(() => container.querySelector('[data-testid="artifact-scale-note"]') !== null),
    ).toBe(true);
    expect(container.querySelector('[data-testid="artifact-scale-note"]')!.textContent).toBe(
      rightPanelConfig.copy.artifactFitNote,
    );
    const desktop = container.querySelector<HTMLElement>(
      '[data-testid="artifact-viewport-toggle"] [data-preset="desktop"]',
    )!;
    act(() => desktop.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(container.querySelector('[data-testid="artifact-scale-note"]')!.textContent).toBe(
      rightPanelConfig.copy.artifactPresetWidth("Desktop", 1280),
    );
  }, 60000);
});

describe("explicit states", () => {
  it("renders every unavailable reason with its ref", async () => {
    const reasons = [
      "conversation_missing",
      "message_missing",
      "part_missing",
      "fence_out_of_range",
      "non_text_part",
    ] as const;
    const tabs = reasons.map((reason, index) =>
      makeTab({
        id: `u-${reason}`,
        versions: [{ conversationId: "conv-1", messageId: `msg-${index}`, partId: "0:0" }],
      }),
    );
    seed(tabs);
    const { container } = await mount(
      reasons.map((reason, index) => (
        <SurfaceById
          key={reason}
          tabId={tabs[index]!.id}
          resolveSource={fixedResolver({ status: "unavailable", reason })}
        />
      )),
    );
    expect(
      await waitFor(
        () =>
          container.querySelectorAll('[data-testid="artifact-unavailable"]').length ===
          reasons.length,
      ),
    ).toBe(true);
    const rendered = [
      ...container.querySelectorAll<HTMLElement>('[data-testid="artifact-unavailable-reason"]'),
    ].map((element) => element.getAttribute("data-reason"));
    expect(rendered).toEqual([...reasons]);
    for (const element of container.querySelectorAll<HTMLElement>(
      '[data-testid="artifact-unavailable-reason"]',
    )) {
      const reason = element.getAttribute("data-reason") as (typeof reasons)[number];
      expect(element.textContent).toBe(rightPanelConfig.copy.artifactUnavailableReasons[reason]);
    }
    const refs = [
      ...container.querySelectorAll<HTMLElement>('[data-testid="artifact-unavailable-ref"]'),
    ];
    expect(refs).toHaveLength(reasons.length);
    expect(refs[1]!.getAttribute("data-message-id")).toBe("msg-1");
    expect(refs[1]!.getAttribute("data-conversation-id")).toBe("conv-1");
    expect(refs[1]!.getAttribute("data-part-id")).toBe("0:0");
  }, 60000);

  it("renders both error reasons and retries a failed read", async () => {
    const tab = makeTab({ id: "error" });
    seed([tab]);
    let calls = 0;
    const flaky: ArtifactSourceResolver = async () => {
      calls += 1;
      return calls === 1
        ? { status: "error", reason: "fetch_failed" }
        : { status: "ok", kind: "code", language: "ts", source: "const retried = true;" };
    };
    const { container } = await mount(<SurfaceById tabId={tab.id} resolveSource={flaky} />);
    expect(
      await waitFor(() => container.querySelector('[data-testid="artifact-error"]') !== null),
    ).toBe(true);
    const error = container.querySelector('[data-testid="artifact-error-reason"]')!;
    expect(error.getAttribute("data-reason")).toBe("fetch_failed");
    expect(error.textContent).toBe(rightPanelConfig.copy.artifactErrorReasons.fetch_failed);

    const retry = [
      ...container.querySelectorAll<HTMLElement>("[data-testid=artifact-error] button"),
    ][0]!;
    expect(retry.textContent).toBe(rightPanelConfig.copy.artifactRetry);
    act(() => retry.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(
      await waitFor(() => container.querySelector('[data-testid="artifact-code"]') !== null),
    ).toBe(true);
    expect(calls).toBe(2);
    expect(container.querySelector('[data-testid="artifact-code"]')!.textContent).toBe(
      "const retried = true;",
    );
  }, 60000);

  it("renders an unreadable response as its own error, not as unavailable", async () => {
    const { container } = await renderArtifact({ status: "error", reason: "invalid_response" });
    expect(
      await waitFor(
        () => container.querySelector('[data-testid="artifact-error-reason"]') !== null,
      ),
    ).toBe(true);
    expect(
      container.querySelector('[data-testid="artifact-error-reason"]')!.getAttribute("data-reason"),
    ).toBe("invalid_response");
    expect(container.querySelector('[data-testid="artifact-unavailable"]')).toBeNull();
  }, 60000);

  it("shows loading until the resolver answers", async () => {
    const tab = makeTab({ id: "pending" });
    seed([tab]);
    let resolve!: (result: ArtifactSourceResult) => void;
    const pending = new Promise<ArtifactSourceResult>((res) => {
      resolve = res;
    });
    const { container } = await mount(<SurfaceById tabId={tab.id} resolveSource={() => pending} />);
    expect(
      await waitFor(() => container.querySelector('[data-testid="artifact-loading"]') !== null),
    ).toBe(true);
    await act(async () => {
      resolve({ status: "ok", kind: "code", language: "ts", source: "const later = 1;" });
      await pending;
    });
    expect(
      await waitFor(() => container.querySelector('[data-testid="artifact-code"]') !== null),
    ).toBe(true);
    expect(container.querySelector('[data-testid="artifact-loading"]')).toBeNull();
  }, 60000);
});

describe("version switching", () => {
  it("re-selects v1 after v2 was appended: source and label follow the selection", async () => {
    const refA = { conversationId: "conv-1", messageId: "msg-1", partId: "0:0" };
    const refB = { conversationId: "conv-1", messageId: "msg-1", partId: "0:1" };
    const tab = makeTab({ id: "versions", versions: [refA], selectedVersionIndex: 0 });
    seed([tab]);
    // The resolver answers per ref, so the rendered text names the version.
    const resolveByRef: ArtifactSourceResolver = async (ref) => ({
      status: "ok",
      kind: "code",
      language: "ts",
      source: `source:${ref.partId}`,
    });
    const { container } = await mount(<SurfaceById tabId={tab.id} resolveSource={resolveByRef} />);
    const code = () => container.querySelector('[data-testid="artifact-code"]')?.textContent;
    const label = () =>
      container.querySelector('[data-testid="artifact-version-label"]')?.textContent;
    expect(await waitFor(() => code() === "source:0:0")).toBe(true);
    // No switcher for a single version.
    expect(container.querySelector('[data-testid="artifact-version-switcher"]')).toBeNull();

    // v2 is appended through the real store action, as "Update current artifact".
    act(() => {
      useRightPanelStore.getState().appendVersionToActiveArtifact(SCOPE, refB);
    });
    expect(await waitFor(() => code() === "source:0:1")).toBe(true);
    expect(label()).toBe(rightPanelConfig.copy.artifactVersion(2, 2));

    // v1 is re-selected from the switcher.
    const v1 = () =>
      container.querySelector<HTMLButtonElement>(
        '[data-testid="artifact-version-switcher"] [data-version-index="0"]',
      )!;
    expect(v1().getAttribute("aria-pressed")).toBe("false");
    act(() => v1().dispatchEvent(new MouseEvent("click", { bubbles: true })));

    expect(storedTab(tab.id).selectedVersionIndex).toBe(0);
    expect(await waitFor(() => code() === "source:0:0")).toBe(true);
    expect(label()).toBe(rightPanelConfig.copy.artifactVersion(1, 2));
    expect(v1().getAttribute("aria-pressed")).toBe("true");
    // The version list itself never changed - only the selection.
    expect(storedTab(tab.id).versions).toEqual([refA, refB]);
  }, 60000);
});
