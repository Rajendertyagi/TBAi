/**
 * Phase 1 registry contract: every catalog component has a registry
 * implementation, and a fixture spec renders through the real
 * `JSONUIProvider` + `Renderer` with TBAi's registry.
 */
import { describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSONUIProvider, Renderer } from "@json-render/react";
import { shadcnComponentDefinitions } from "@json-render/shadcn/catalog";
import { GenUIFallback, registry } from "@web/features/genui/registry.tsx";

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

function mount(node: React.ReactNode): { root: Root; container: HTMLElement } {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(node));
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

describe("GenUI registry", () => {
  it("registers an implementation for every catalog component", () => {
    const catalogNames = Object.keys(shadcnComponentDefinitions).sort();
    const registryNames = Object.keys(registry).sort();
    expect(registryNames).toEqual(catalogNames);
    expect(registryNames).toHaveLength(36);
  });

  it("renders a fixture spec through the real provider and renderer", () => {
    const { container } = mount(
      <JSONUIProvider registry={registry}>
        <Renderer
          registry={registry}
          fallback={GenUIFallback}
          spec={
            {
              root: "main",
              elements: {
                main: {
                  type: "Card",
                  props: { title: "Fixture card", description: "rendered" },
                  children: ["text", "badge"],
                },
                text: { type: "Text", props: { text: "Hello from the registry" } },
                badge: { type: "Badge", props: { text: "ok" } },
              },
            } as never
          }
        />
      </JSONUIProvider>,
    );
    expect(container.textContent).toContain("Fixture card");
    expect(container.textContent).toContain("Hello from the registry");
    expect(container.textContent).toContain("ok");
  });

  it("renders the readable fallback for an unknown component type", () => {
    const { container } = mount(
      <JSONUIProvider registry={registry}>
        <Renderer
          registry={registry}
          fallback={GenUIFallback}
          spec={
            {
              root: "main",
              elements: {
                main: { type: "NotARealComponent", props: { title: "Mystery" }, children: [] },
              },
            } as never
          }
        />
      </JSONUIProvider>,
    );
    expect(container.querySelector('[data-genui-fallback="NotARealComponent"]')).not.toBeNull();
    expect(container.textContent).toContain("Mystery");
  });
});
