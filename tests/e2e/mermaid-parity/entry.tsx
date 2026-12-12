/**
 * Mermaid parity evaluation page.
 *
 * Renders the SAME mermaid source through:
 *  (i) TBAi's renderer (`MermaidRendererInner`, the real component), and
 *  (ii) native Streamdown mermaid (`plugins.mermaid` + controls + config).
 *
 * Evaluation-only: not part of the app bundle, `web/src` untouched. Bundled by
 * the spec's `beforeAll` with the web workspace as cwd so the renderer's `@/`
 * aliases resolve, then served through Playwright route interception.
 */
// React and react-dom come from the WEB workspace on purpose: the renderer under
// evaluation resolves its own React from web/node_modules, and two React copies
// break hooks/context. Importing the same files keeps one instance.
// eslint-disable-next-line import/no-relative-packages -- spike-only resolution (web workspace deps)
import { useEffect, useState } from "../../../web/node_modules/react/index.js";
// eslint-disable-next-line import/no-relative-packages -- spike-only resolution (web workspace deps)
import { createRoot } from "../../../web/node_modules/react-dom/client.js";
// eslint-disable-next-line import/no-relative-packages -- spike-only resolution (web workspace deps)
import { Streamdown } from "../../../web/node_modules/streamdown/dist/index.js";
// eslint-disable-next-line import/no-relative-packages -- spike-only resolution (web workspace deps)
import { mermaid as mermaidPlugin } from "../../../web/node_modules/@streamdown/mermaid/dist/index.js";
// eslint-disable-next-line import/no-relative-packages -- the REAL TBAi renderer under evaluation
import { MermaidRendererInner } from "../../../web/src/components/assistant-ui/elements/streamdownMermaid.tsx";

const SOURCE = [
  "flowchart TD",
  "  A[Start] --> B{Done?}",
  "  B -->|yes| C[Done]",
  "  B -->|no| A",
].join("\n");

const FENCE = "```";

const Pre = (props: Record<string, unknown>) => <pre {...props} />;
const Code = (props: Record<string, unknown>) => <code {...props} />;
const COMPONENTS = { Pre, Code };

/** Valid rgb theme variables: what a host must supply to native mermaid. */
const RGB_CONFIG = {
  theme: "base" as const,
  themeVariables: {
    background: "#ffffff",
    primaryColor: "#e8e8ff",
    primaryTextColor: "#111111",
    lineColor: "#333333",
  },
};

/**
 * The oklch config our app tokens would produce if passed through unchanged.
 * Mermaid's d3-color rejects it - the reason `buildMermaidConfig` normalizes.
 */
const OKLCH_CONFIG = {
  theme: "base" as const,
  themeVariables: {
    background: "oklch(96.74% .0013 286.4)",
  },
};

function CustomSection() {
  return (
    <section data-section="custom" className="rounded border p-2">
      <h2 className="text-sm font-semibold">custom renderer</h2>
      <div data-testid="custom-host">
        <MermaidRendererInner
          code={SOURCE}
          language="mermaid"
          components={COMPONENTS}
          isIncomplete={false}
          viewportNear={true}
        />
      </div>
    </section>
  );
}

function CustomStreamingSection() {
  return (
    <section data-section="custom-streaming" className="rounded border p-2">
      <h2 className="text-sm font-semibold">custom renderer, incomplete fence</h2>
      <div data-testid="custom-streaming-host">
        <MermaidRendererInner
          code={SOURCE}
          language="mermaid"
          components={COMPONENTS}
          isIncomplete={true}
          viewportNear={true}
        />
      </div>
    </section>
  );
}

function NativeSection({ config, text }: { config: Record<string, unknown>; text: string }) {
  return (
    <section data-section="native" className="rounded border p-2">
      <h2 className="text-sm font-semibold">native Streamdown mermaid</h2>
      <div data-testid="native-host">
        <Streamdown
          mode="streaming"
          plugins={{ mermaid: mermaidPlugin }}
          controls={{ mermaid: { panZoom: true, fullscreen: true, download: true, copy: true } }}
          mermaid={{ config }}
          shikiTheme={["github-light", "github-dark"]}
        >
          {text}
        </Streamdown>
      </div>
    </section>
  );
}

/** Off-screen pair: neither may render until scrolled near (IO deferral). */
function OffscreenSection() {
  return (
    <section data-section="offscreen">
      <h2 className="text-sm font-semibold">off-screen (below 2500px)</h2>
      <div data-testid="offscreen-custom">
        <MermaidRendererInner
          code={SOURCE}
          language="mermaid"
          components={COMPONENTS}
          isIncomplete={false}
        />
      </div>
      <div data-testid="offscreen-native">
        <Streamdown
          mode="streaming"
          plugins={{ mermaid: mermaidPlugin }}
          controls={{ mermaid: { panZoom: true } }}
          mermaid={{ config: RGB_CONFIG }}
          shikiTheme={["github-light", "github-dark"]}
        >
          {`${FENCE}mermaid\n${SOURCE}\n${FENCE}`}
        </Streamdown>
      </div>
    </section>
  );
}

function App() {
  const [config, setConfig] = useState<Record<string, unknown>>(RGB_CONFIG);
  const [text, setText] = useState(`${FENCE}mermaid\n${SOURCE}\n${FENCE}`);
  const [theme, setTheme] = useState<"light" | "dark">("light");

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="native-break-config"
          onClick={() => setConfig(OKLCH_CONFIG)}
        >
          native: switch to oklch config
        </button>
        <button
          type="button"
          data-testid="native-invalid-source"
          onClick={() => setText(`${FENCE}mermaid\ngraph TD; A[[[-->\n${FENCE}`)}
        >
          native: replace source with invalid
        </button>
        <button
          type="button"
          data-testid="toggle-theme"
          onClick={() => setTheme((value) => (value === "light" ? "dark" : "light"))}
        >
          toggle .dark
        </button>
        <button
          type="button"
          data-testid="native-streaming"
          onClick={() => setText(`${FENCE}mermaid\nflowchart TD\n  A-->B`)}
        >
          native: stream an incomplete fence
        </button>
      </div>
      <CustomSection />
      <CustomStreamingSection />
      <NativeSection config={config} text={text} />
      <div style={{ height: 2500 }} />
      <OffscreenSection />
    </div>
  );
}

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("parity page: #root missing");
createRoot(rootElement).render(<App />);
