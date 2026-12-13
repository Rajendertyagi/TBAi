/**
 * GenUI fence-carrier compatibility spike.
 *
 * Proves, against the exact installed TBAi Streamdown version, the carrier the
 * GenUI plan locks: a `spec` / `ui-spec` fence reaches a `plugins.renderers`
 * component with the fence text and the incomplete flag, grows without
 * remounting, is not claimed for `json`/`jsonl`, can be gated to plain code in
 * a reasoning context, and has a deterministic identity helper.
 *
 * Spike only: the probe renderer lives here, not in the product registry.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { act, createContext, useContext, useEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Streamdown, type CustomRendererProps } from "streamdown";

interface ProbeHit {
  readonly code: string;
  readonly isIncomplete: boolean;
  readonly language: string;
}

const hits: ProbeHit[] = [];
let mounts = 0;
let probeRenders = 0;

/** Test-only reasoning flag; the product flag lives in reasoning.aui.tsx. */
const ReasoningSpikeContext = createContext(false);

/** The trivial spec renderer the carrier proof uses. */
function SpecProbe({ code, isIncomplete, language }: CustomRendererProps) {
  const mounted = useRef(false);
  useEffect(() => {
    if (mounted.current) return;
    mounted.current = true;
    mounts += 1;
  }, []);
  probeRenders += 1;
  hits.push({ code, isIncomplete, language });
  const inReasoning = useContext(ReasoningSpikeContext);
  if (inReasoning) return <pre data-testid="reasoning-code">{code}</pre>;
  return <div data-testid="spec-ui">{code}</div>;
}

const RENDERERS = [
  { language: "spec", component: SpecProbe },
  { language: "ui-spec", component: SpecProbe },
];

interface Mounted {
  readonly root: Root;
  readonly container: HTMLElement;
  render(next: string): Promise<void>;
}

const mounted: Mounted[] = [];

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
  hits.length = 0;
  mounts = 0;
  probeRenders = 0;
});

async function waitFor(predicate: () => boolean, budgetMs = 10000): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
  return predicate();
}

async function mountText(
  text: string,
  options: { animating?: boolean; reasoning?: boolean } = {},
): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (next: string) =>
    act(async () => {
      root.render(
        <ReasoningSpikeContext.Provider value={options.reasoning ?? false}>
          <Streamdown
            mode="streaming"
            isAnimating={options.animating ?? false}
            parseIncompleteMarkdown={options.animating ?? false}
            plugins={{ renderers: RENDERERS }}
            shikiTheme={["github-light", "github-dark"]}
          >
            {next}
          </Streamdown>
        </ReasoningSpikeContext.Provider>,
      );
    });
  await render(text);
  const entry: Mounted = { root, container, render };
  mounted.push(entry);
  return entry;
}

const OPEN = '```spec\n{"op":"add","path":"/root","value":"main"}';

describe("GenUI fence carrier", () => {
  it("delivers growing fence text with isIncomplete, without remounting", async () => {
    const entry = await mountText(OPEN, { animating: true });
    expect(await waitFor(() => hits.length > 0)).toBe(true);
    expect(hits.at(-1)?.isIncomplete).toBe(true);
    expect(hits.at(-1)?.language).toBe("spec");
    expect(hits.at(-1)?.code).toContain("/root");
    const firstMounts = mounts;
    expect(firstMounts).toBe(1);

    const second = `${OPEN}\n{"op":"add","path":"/elements/main","value":{"type":"Card"}}`;
    await entry.render(second);
    expect(await waitFor(() => (hits.at(-1)?.code ?? "").includes("/elements/main"))).toBe(true);
    // Same mounted renderer, only a new render.
    expect(mounts).toBe(firstMounts);
    expect(probeRenders).toBeGreaterThan(firstMounts);

    // Closing the fence clears the incomplete flag.
    await entry.render(`${second}\n\`\`\``);
    expect(await waitFor(() => hits.at(-1)?.isIncomplete === false)).toBe(true);
  }, 30000);

  it("routes the ui-spec alias to the same renderer", async () => {
    await mountText('```ui-spec\n{"op":"add","path":"/root","value":"main"}\n```');
    expect(await waitFor(() => hits.length > 0)).toBe(true);
    expect(hits.at(-1)?.language).toBe("ui-spec");
  }, 30000);

  it("does not claim json or jsonl fences", async () => {
    const entry = await mountText('```json\n{"a":1}\n```\n\n```jsonl\n{"b":2}\n```');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(hits).toEqual([]);
    expect(entry.container.querySelectorAll('[data-streamdown="code-block"]').length).toBe(2);
  }, 30000);

  it("renders plain code inside a reasoning context, UI outside it", async () => {
    await mountText('```spec\n{"op":"add","path":"/root","value":"main"}\n```', {
      reasoning: true,
    });
    expect(await waitFor(() => hits.length > 0)).toBe(true);
    expect(document.querySelector('[data-testid="reasoning-code"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="spec-ui"]')).toBeNull();

    hits.length = 0;
    await mountText('```spec\n{"op":"add","path":"/root","value":"main"}\n```', {
      reasoning: false,
    });
    expect(await waitFor(() => hits.length > 0)).toBe(true);
    expect(document.querySelector('[data-testid="spec-ui"]')).not.toBeNull();
  }, 30000);
});

/**
 * Deterministic fence identity from the message text.
 *
 * Streamdown's CustomRendererProps carries no ordinal, so identity comes from
 * where the fence starts in the message text. Identical fences are still
 * distinct because their start indexes differ; the content hash plus an
 * occurrence counter is the documented fallback for a counter-context design.
 */
function fenceIdentities(text: string): Array<{ start: number; fallback: string }> {
  const identities: Array<{ start: number; fallback: string }> = [];
  const occurrences = new Map<string, number>();
  const pattern = /^[ \t]{0,3}(`{3,}|~{3,})(spec|ui-spec)\b/gm;
  for (const match of text.matchAll(pattern)) {
    const source = match[0];
    const occurrence = occurrences.get(source) ?? 0;
    occurrences.set(source, occurrence + 1);
    identities.push({ start: match.index ?? 0, fallback: `${source}#${occurrence}` });
  }
  return identities;
}

describe("deterministic fence identity", () => {
  it("gives identical fences distinct identities", () => {
    const text = "```spec\n{}\n```\n\n```spec\n{}\n```";
    const ids = fenceIdentities(text);
    expect(ids).toHaveLength(2);
    expect(ids[0]?.start).not.toBe(ids[1]?.start);
    expect(ids[0]?.fallback).not.toBe(ids[1]?.fallback);
  });

  it("ignores fences of other languages", () => {
    const text = "```json\n{}\n```\n\n```spec\n{}\n```";
    expect(fenceIdentities(text)).toHaveLength(1);
  });
});
