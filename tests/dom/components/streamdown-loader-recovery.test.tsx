/**
 * Mermaid engine-access recovery at the behavior level (see the describe
 * block for honest scope: bun's mock.module cannot simulate fail-then-succeed
 * dynamic imports, so promise-cache clearing has no automated proof here).
 *
 * `@streamdown/mermaid` is mocked before the loader import.
 */
import { describe, expect, it, mock } from "bun:test";

let mermaidAccesses = 0;

const fakeMermaidPlugin = {
  name: "mermaid" as const,
  type: "diagram" as const,
  language: "mermaid",
  getMermaid: () => {
    mermaidAccesses += 1;
    if (mermaidAccesses === 1) throw new Error("mermaid engine boom");
    return {
      initialize: () => {},
      render: async () => ({ svg: "<svg/>" }),
    };
  },
};

const mermaidFactory = () => ({ mermaid: fakeMermaidPlugin });

// Single bare-specifier registration: dual registration made bun
// snapshot/cache namespaces inconsistently across the retry.
mock.module("@streamdown/mermaid", mermaidFactory);

// Imported AFTER the mocks are registered.
const { loadMermaidPlugin } = await import(
  "@web/components/assistant-ui/elements/streamdownPlugins.ts"
);

describe("mermaid engine-access recovery (behavior level)", () => {
  // HONEST SCOPE: this proves a failing first `getMermaid()` access
  // surfaces as an error and the NEXT attempt succeeds — it does NOT
  // prove the `loadMermaidPlugin` promise-cache clearing line. Bun's
  // mock.module cannot simulate a fail-then-succeed dynamic import
  // (failed factories cache an empty namespace; throwing getters escape
  // synchronously during linking — both verified empirically), so true
  // import-rejection recovery has no automated proof here; the clearing
  // line is covered by inspection and the renderer's Retry path
  // (streamdown-mermaid.test.tsx) exercises recovery end-to-end.
  it("does not replay a failure: next engine access succeeds", async () => {
    const plugin = await loadMermaidPlugin();
    expect(plugin).toBe(fakeMermaidPlugin);

    let firstError: unknown = null;
    try {
      plugin.getMermaid();
    } catch (cause) {
      firstError = cause;
    }
    expect(firstError).toBeInstanceOf(Error);
    expect((firstError as Error).message).toBe("mermaid engine boom");

    const again = await loadMermaidPlugin();
    const instance = again.getMermaid();
    const rendered = await instance.render("recovery-1", "graph TD;");
    expect(rendered.svg).toBe("<svg/>");
    expect(mermaidAccesses).toBe(2);
  });
});
