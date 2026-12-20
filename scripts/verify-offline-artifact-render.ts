/**
 * P4b-3 browser half: an offline React artifact renders in a real browser
 * under the packaged CSP with ZERO console, CORS or CSP errors.
 *
 * ## What is real here
 *
 * - the running TBAi backend, started by this script on a free loopback port
 *   with a disposable `DATA_DIR` (nothing of the maintainer's is read or
 *   written);
 * - the REAL harness builder (`web/src/features/right-panel/artifact/
 *   artifactHarness.ts`), bundled for the browser by Bun - the same
 *   transpiler the backend uses - rather than a hand-written copy of its
 *   output;
 * - the REAL `GET /api/workbench/preview-libs/*` and
 *   `POST /api/workbench/artifacts/transpile` endpoints;
 * - the REAL packaged CSP from `src-tauri/tauri.conf.json`, delivered as the
 *   document's response header so the `srcdoc` iframe inherits it exactly as
 *   it does in the packaged WebView2 app.
 *
 * ## What is simulated
 *
 * The host page and the harness bundle are fulfilled by Playwright at the
 * app's own origin, so no test file is written into `dist/web`. Everything
 * after that - manifest fetch, transpile POST, srcdoc assembly, the sandboxed
 * iframe - runs against the real server.
 *
 * ## What this does NOT prove
 *
 * The packaged WebView2 half. `tauri-driver` and `msedgedriver` are not
 * installed here, so the packaged proof stays open under the G1 environment
 * gate: `bun run verify:packaged-origin` (see
 * `docs/2026-12-17-workspace-p0-evidence.md`).
 *
 * ## Why `--negative` exists
 *
 * A gate that has never failed is a comment (AGENTS.md §6b rule 8). With
 * `--negative` the P4b `script-src` tokens are removed from the policy and the
 * run must observe a CSP violation and NO rendered artifact. If it renders
 * anyway, the gate is not measuring the policy and the run fails.
 *
 * Usage:
 *   bun scripts/verify-offline-artifact-render.ts
 *   bun scripts/verify-offline-artifact-render.ts --negative
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type ConsoleMessage, type Frame, type Page } from "playwright";
import { allocateFreePort, errorMessage, sleep, stopProcessTree } from "./lib/process";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The packaged policy is read from the real config, never copied here. */
const TAURI_CONFIG = path.join(REPO_ROOT, "src-tauri", "tauri.conf.json");

/** The real harness module this gate exercises. */
const HARNESS_ENTRY = path.join(
  REPO_ROOT,
  "web",
  "src",
  "features",
  "right-panel",
  "artifact",
  "artifactHarness.ts",
);

/** The built preview-lib manifest the backend serves (P4b-0 output). */
const PREVIEW_LIBS_MANIFEST = path.join(REPO_ROOT, "dist", "web", "preview-libs", "manifest.json");

/** Path the driver fulfils as the app-origin host page. */
const GATE_PATH = "/__offline-artifact-gate";
/** Path the driver fulfils with the Bun-built harness module. */
const HARNESS_PATH = `${GATE_PATH}/harness.js`;

const READY_TIMEOUT_MS = 60_000;
const RENDER_TIMEOUT_MS = 30_000;
/** Bound for the negative run's "it must not render" wait. */
const NEGATIVE_RENDER_WAIT_MS = 8_000;
/** Time the artifact gets to produce late console/network errors. */
const SETTLE_MS = 1_000;
const POLL_MS = 200;

/**
 * The hand-written artifact: Tailwind utilities, a Lucide icon and a Recharts
 * chart, all from the local import map. Nothing here is fetched from a CDN.
 */
const ARTIFACT_SOURCE = `import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { CheckCircle2 } from "lucide-react";

const DATA = [
  { label: "Unit", value: 8 },
  { label: "Gate", value: 13 },
  { label: "Live", value: 21 },
];

export default function App() {
  return (
    <div data-testid="gate-root" className="p-4 flex flex-col gap-3">
      <div data-testid="gate-heading" className="text-lg font-semibold">
        Offline artifact gate
      </div>
      <CheckCircle2 data-testid="gate-icon" className="h-6 w-6 text-emerald-600" />
      <BarChart width={320} height={180} data={DATA}>
        <CartesianGrid strokeDasharray="3 3" />
        <XAxis dataKey="label" />
        <YAxis />
        <Bar dataKey="value" fill="#2563eb" />
      </BarChart>
    </div>
  );
}
`;

/** The P4b tokens this gate is about. */
const P4B_SCRIPT_TOKENS = ["http://127.0.0.1:*", "http://localhost:*", "blob:"] as const;

/** One console message, flattened for evidence. */
interface ConsoleEntry {
  readonly type: string;
  readonly text: string;
  readonly url: string;
}

/** One bridge message the sandbox posted with the right token and sender. */
interface BridgeEntry {
  readonly type: string;
  readonly payload: unknown;
}

/** The state the host page publishes for the driver to read. */
interface GateState {
  stage: string;
  error: string | null;
  token: string | null;
  manifestModules: number;
  compiledChars: number;
  srcdocChars: number;
  sandbox: string | null;
  bridge: BridgeEntry[];
  rejectedBridgeMessages: number;
}

/** A CSP violation reported by the host document's own listener. */
interface CspViolation {
  readonly directive: string;
  readonly blockedURI: string;
  readonly sourceFile: string;
  readonly line: number;
}

/** Everything one run observed, before any judgement. */
interface RunEvidence {
  readonly negative: boolean;
  readonly origin: string;
  readonly policy: string;
  readonly gate: GateState | null;
  /** Why waiting for the host page ended early, when it did. */
  readonly waitError: string | null;
  /** The CSP the host page response actually carried, read from the wire. */
  readonly deliveredPolicy: string | null;
  readonly hostViolations: CspViolation[];
  readonly console: ConsoleEntry[];
  readonly pageErrors: string[];
  readonly failedRequests: string[];
  readonly apiResponses: { url: string; status: number }[];
  readonly previewLibRequests: string[];
  readonly renderedIcon: boolean;
  readonly renderedChart: boolean;
  readonly tailwindApplied: boolean;
}

/** Read the packaged CSP string from the real Tauri config. */
function readPackagedCsp(): string {
  const config = JSON.parse(fs.readFileSync(TAURI_CONFIG, "utf8")) as {
    app?: { security?: { csp?: unknown } };
  };
  const csp = config.app?.security?.csp;
  if (typeof csp !== "string" || csp.trim().length === 0) {
    throw new Error(`${TAURI_CONFIG} declares no app.security.csp string`);
  }
  return csp;
}

/**
 * The policy with the P4b tokens removed from `script-src`.
 *
 * Only the negative run uses it: it reconstructs the pre-gate policy so the
 * same gate can be shown to fail without the delta it exists to prove.
 */
export function policyWithoutP4bTokens(csp: string): string {
  return csp
    .split(";")
    .map((part) => {
      const tokens = part
        .trim()
        .split(/\s+/)
        .filter((token) => token.length > 0);
      if (tokens[0] !== "script-src") return part.trim();
      return tokens
        .filter((token) => !(P4B_SCRIPT_TOKENS as readonly string[]).includes(token))
        .join(" ");
    })
    .filter((part) => part.length > 0)
    .join("; ");
}

/**
 * Classify console/network text as a CSP violation.
 *
 * Chromium reports every blocked load as a console error naming the violated
 * directive, which is the only channel that reaches a parent for an opaque
 * `srcdoc` child (it cannot be instrumented from outside).
 */
export function isCspViolationText(text: string): boolean {
  return /content security policy/i.test(text);
}

/** Classify console/network text as a CORS failure. */
export function isCorsErrorText(text: string): boolean {
  return /cors|access-control|cross-origin/i.test(text);
}

/** JSON with `<` escaped, so an artifact can never close the host script. */
function embedJson(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

/** The host page: mounts the real harness against the real endpoints. */
function buildGateDocument(): string {
  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>TBAi offline artifact render gate</title></head>
  <body>
    <div id="artifact-host"></div>
    <script type="module">
      import {
        ARTIFACT_SANDBOX,
        buildArtifactHarness,
        createArtifactBridgeToken,
      } from ${JSON.stringify(HARNESS_PATH)};

      const ARTIFACT_SOURCE = ${embedJson(ARTIFACT_SOURCE)};
      const gate = {
        stage: "start",
        error: null,
        token: null,
        manifestModules: 0,
        compiledChars: 0,
        srcdocChars: 0,
        sandbox: null,
        bridge: [],
        rejectedBridgeMessages: 0,
      };
      window.__gate = gate;
      window.__cspViolations = [];
      document.addEventListener("securitypolicyviolation", function (event) {
        window.__cspViolations.push({
          directive: event.violatedDirective,
          blockedURI: event.blockedURI,
          sourceFile: event.sourceFile,
          line: event.lineno,
        });
      });

      async function main() {
        gate.stage = "manifest";
        const manifestResponse = await fetch("/api/workbench/preview-libs/manifest.json");
        if (!manifestResponse.ok) {
          throw new Error("the preview-libs manifest answered " + manifestResponse.status);
        }
        const manifest = await manifestResponse.json();
        gate.manifestModules = Object.keys(manifest.modules || {}).length;

        gate.stage = "transpile";
        const transpileResponse = await fetch("/api/workbench/artifacts/transpile", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: ARTIFACT_SOURCE, language: "tsx" }),
        });
        const compiled = await transpileResponse.json();
        if (!transpileResponse.ok) {
          throw new Error(
            "the transpile endpoint answered " +
              transpileResponse.status +
              ": " +
              JSON.stringify(compiled),
          );
        }
        gate.compiledChars = String(compiled.code || "").length;

        gate.stage = "harness";
        const token = createArtifactBridgeToken();
        gate.token = token;
        const harnessDocument = buildArtifactHarness({
          kind: "tsx",
          source: ARTIFACT_SOURCE,
          token: token,
          compiled: { code: compiled.code, exports: compiled.exports || [] },
          apiBaseUrl: location.origin,
          manifest: manifest,
        });
        if (!harnessDocument) throw new Error("the harness refused the compiled artifact");
        gate.srcdocChars = harnessDocument.srcdoc.length;

        gate.stage = "mount";
        const iframe = document.createElement("iframe");
        iframe.id = "artifact-iframe";
        iframe.setAttribute("sandbox", ARTIFACT_SANDBOX);
        gate.sandbox = iframe.getAttribute("sandbox");
        window.addEventListener("message", function (event) {
          const data = event.data;
          if (!data || typeof data !== "object" || data.token !== token) {
            gate.rejectedBridgeMessages += 1;
            return;
          }
          if (event.source !== iframe.contentWindow) {
            gate.rejectedBridgeMessages += 1;
            return;
          }
          gate.bridge.push({ type: data.type, payload: data.payload });
        });
        iframe.srcdoc = harnessDocument.srcdoc;
        document.getElementById("artifact-host").append(iframe);
        gate.stage = "mounted";
      }

      main().catch(function (error) {
        gate.error = String((error && error.stack) || error);
      });
    </script>
  </body>
</html>`;
}

/** Spawn the real backend on `port` with a disposable data directory. */
function startBackend(port: number, dataDir: string): ChildProcess {
  for (const dir of ["workspace", "xdg-config", "xdg-data", "xdg-cache", "xdg-state"]) {
    fs.mkdirSync(path.join(dataDir, dir), { recursive: true });
  }
  return spawn(process.execPath, [path.join(REPO_ROOT, "src", "index.ts")], {
    cwd: REPO_ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      WORKSPACE_DIR: path.join(dataDir, "workspace"),
      NODE_ENV: "production",
      XDG_CONFIG_HOME: path.join(dataDir, "xdg-config"),
      XDG_DATA_HOME: path.join(dataDir, "xdg-data"),
      XDG_CACHE_HOME: path.join(dataDir, "xdg-cache"),
      XDG_STATE_HOME: path.join(dataDir, "xdg-state"),
    },
  });
}

/** Wait until this backend answers, and stop early if it exits. */
async function waitForBackend(origin: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  const exited: { code: number | null } = { code: null };
  child.once("exit", (code) => {
    exited.code = code;
  });
  for (;;) {
    if (exited.code !== null) {
      throw new Error(`the backend exited with ${exited.code} before becoming ready`);
    }
    try {
      const response = await fetch(`${origin}/readyz`);
      if (response.ok) return;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) {
      throw new Error(`the backend did not become ready within ${READY_TIMEOUT_MS} ms`);
    }
    await sleep(POLL_MS);
  }
}

/**
 * Bundle the real harness module for the browser.
 *
 * `import.meta.env` is Vite's compile-time object, so a raw Bun bundle must
 * define it the way the production web build does - otherwise the reachable
 * frontend logger throws on `import.meta.env.DEV` inside the browser.
 */
async function buildHarnessBundle(): Promise<string> {
  const result = await Bun.build({
    entrypoints: [HARNESS_ENTRY],
    target: "browser",
    format: "esm",
    define: {
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": '"production"',
    },
  });
  if (!result.success || result.outputs.length !== 1) {
    throw new Error(
      `could not bundle the harness: ${result.logs.map((log) => String(log)).join("\n")}`,
    );
  }
  return result.outputs[0]!.text();
}

/** Whether a frame renders `selector` within `timeoutMs`, without throwing. */
async function frameHas(frame: Frame, selector: string, timeoutMs: number): Promise<boolean> {
  try {
    await frame.waitForSelector(selector, { timeout: timeoutMs });
    return true;
  } catch {
    return false;
  }
}

/** Tailwind really processed the artifact's classes (utility values applied). */
async function tailwindApplied(frame: Frame, timeoutMs: number): Promise<boolean> {
  try {
    await frame.waitForFunction(
      () => {
        const heading = document.querySelector('[data-testid="gate-heading"]');
        const root = document.querySelector('[data-testid="gate-root"]');
        if (!heading || !root) return false;
        return (
          getComputedStyle(heading).fontWeight === "600" &&
          getComputedStyle(root).paddingTop === "16px"
        );
      },
      undefined,
      { timeout: timeoutMs },
    );
    return true;
  } catch {
    return false;
  }
}

/** Run one gate pass and collect everything it observed. */
async function observe(input: {
  readonly origin: string;
  readonly policy: string;
  readonly harnessJs: string;
  readonly negative: boolean;
}): Promise<RunEvidence> {
  const consoleEntries: ConsoleEntry[] = [];
  const pageErrors: string[] = [];
  const failedRequests: string[] = [];
  const apiResponses: { url: string; status: number }[] = [];
  const previewLibRequests: string[] = [];
  let deliveredPolicy: string | null = null;

  // Chromium's Local Network Access permission treats an opaque-origin frame
  // as not-local and refuses its requests to loopback, which no permission can
  // be granted for an opaque origin. That check is a browser permission gate,
  // orthogonal to CSP/CORS (the thing this gate measures), so it is disabled
  // here. Whether WebView2 enforces it stays part of the packaged gate.
  const browser = await chromium.launch({
    args: ["--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests"],
  });
  try {
    const page: Page = await browser.newPage();
    page.on("console", (message: ConsoleMessage) => {
      consoleEntries.push({
        type: message.type(),
        text: message.text(),
        url: message.location().url,
      });
    });
    page.on("pageerror", (error) => pageErrors.push(String(error)));
    page.on("requestfailed", (request) =>
      failedRequests.push(`${request.url()} (${request.failure()?.errorText ?? "failed"})`),
    );
    page.on("response", (response) => {
      const url = response.url();
      if (response.request().resourceType() === "document") {
        deliveredPolicy = response.headers()["content-security-policy"] ?? deliveredPolicy;
      }
      if (url.includes("/api/workbench/")) {
        apiResponses.push({ url, status: response.status() });
      }
      if (url.includes("/api/workbench/preview-libs/")) previewLibRequests.push(url);
    });

    // The host page and the harness module are served AT the app origin by the
    // driver. The packaged CSP rides on the host page as a real response
    // header, so the srcdoc iframe inherits it exactly as it does in WebView2.
    await page.route(
      (url) => url.origin === input.origin && url.pathname === GATE_PATH,
      (route) =>
        route.fulfill({
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": input.policy,
          },
          body: buildGateDocument(),
        }),
    );
    await page.route(
      (url) => url.origin === input.origin && url.pathname === HARNESS_PATH,
      (route) =>
        route.fulfill({
          status: 200,
          headers: { "Content-Type": "text/javascript; charset=utf-8" },
          body: input.harnessJs,
        }),
    );

    await page.goto(`${input.origin}${GATE_PATH}`);
    let waitError: string | null = null;
    try {
      await page.waitForFunction(
        () => {
          const gate = (window as unknown as { __gate?: GateState }).__gate;
          return gate !== undefined && (gate.stage === "mounted" || gate.error !== null);
        },
        undefined,
        { timeout: RENDER_TIMEOUT_MS },
      );
    } catch (error) {
      waitError = errorMessage(error);
    }

    const gate = await page.evaluate(
      () => (window as unknown as { __gate?: GateState }).__gate ?? null,
    );

    let renderedIcon = false;
    let renderedChart = false;
    let tailwind = false;
    const handle = await page.$("#artifact-iframe");
    const frame = handle ? await handle.contentFrame() : null;
    if (frame) {
      renderedIcon = await frameHas(
        frame,
        '[data-testid="gate-icon"]',
        input.negative ? NEGATIVE_RENDER_WAIT_MS : RENDER_TIMEOUT_MS,
      );
      renderedChart = await frameHas(
        frame,
        ".recharts-wrapper",
        input.negative ? NEGATIVE_RENDER_WAIT_MS : RENDER_TIMEOUT_MS,
      );
      if (!input.negative) tailwind = await tailwindApplied(frame, RENDER_TIMEOUT_MS);
    }

    // Late errors (async module loads, Tailwind processing, animation frames)
    // land after the DOM markers, so the verdict is taken after a settle.
    await sleep(SETTLE_MS);

    const hostViolations =
      (await page.evaluate(
        () => (window as unknown as { __cspViolations?: CspViolation[] }).__cspViolations ?? [],
      )) ?? [];
    return {
      negative: input.negative,
      origin: input.origin,
      policy: input.policy,
      gate,
      waitError,
      deliveredPolicy,
      hostViolations,
      console: consoleEntries,
      pageErrors,
      failedRequests,
      apiResponses,
      previewLibRequests,
      renderedIcon,
      renderedChart,
      tailwindApplied: tailwind,
    };
  } finally {
    await browser.close();
  }
}

/** Judge one run; an empty list means it is evidence. */
export function assess(evidence: RunEvidence): string[] {
  const failures: string[] = [];
  const consoleErrors = evidence.console.filter((entry) => entry.type === "error");
  const cspFromConsole = consoleErrors.filter((entry) => isCspViolationText(entry.text));
  const corsErrors = consoleErrors.filter((entry) => isCorsErrorText(entry.text));
  const bridgeErrors = (evidence.gate?.bridge ?? []).filter((entry) => entry.type === "error");

  if (evidence.waitError !== null)
    failures.push(`the host page never settled: ${evidence.waitError}`);
  if (evidence.gate?.error) failures.push(`the host page failed: ${evidence.gate.error}`);
  // The policy must be the one on the wire, or the run proves nothing about it.
  if (evidence.deliveredPolicy !== evidence.policy) {
    failures.push(
      `the host page was served with ${JSON.stringify(evidence.deliveredPolicy)}, not the requested policy`,
    );
  }

  if (evidence.negative) {
    if (evidence.renderedIcon || evidence.renderedChart) {
      failures.push(
        "the artifact rendered although the P4b script-src tokens were removed - the gate cannot fail",
      );
    }
    // A blocked module surfaces three ways: a console CSP error, a document
    // violation event, or the harness bridge reporting the failed import.
    if (cspFromConsole.length + evidence.hostViolations.length + bridgeErrors.length === 0) {
      failures.push(
        "nothing was blocked with the P4b script-src tokens removed - the gate is not measuring the policy",
      );
    }
    return failures;
  }

  if (evidence.gate === null || evidence.gate.stage !== "mounted") {
    failures.push(`the host page did not mount the harness (stage ${evidence.gate?.stage})`);
  }
  const sandbox = evidence.gate?.sandbox ?? "";
  if (!sandbox.includes("allow-scripts")) failures.push("the iframe is not allow-scripts");
  if (sandbox.includes("allow-same-origin")) {
    failures.push("the iframe allows same-origin - the sandbox isolation is gone");
  }
  if (sandbox.includes("allow-top-navigation")) {
    failures.push("the iframe allows top navigation");
  }
  if (!evidence.renderedIcon) failures.push("the Lucide icon did not render inside the iframe");
  if (!evidence.renderedChart) failures.push("the Recharts chart did not render inside the iframe");
  if (!evidence.tailwindApplied) {
    failures.push("Tailwind utilities were not applied inside the iframe");
  }
  if (consoleErrors.length > 0) {
    failures.push(`console errors: ${consoleErrors.map((entry) => entry.text).join(" | ")}`);
  }
  if (cspFromConsole.length + evidence.hostViolations.length > 0) {
    failures.push(
      `CSP violations: ${cspFromConsole.length} console + ${evidence.hostViolations.length} document event(s)`,
    );
  }
  if (corsErrors.length > 0) {
    failures.push(`CORS errors: ${corsErrors.map((entry) => entry.text).join(" | ")}`);
  }
  if (evidence.pageErrors.length > 0) {
    failures.push(`page errors: ${evidence.pageErrors.join(" | ")}`);
  }
  if (evidence.failedRequests.length > 0) {
    failures.push(`failed requests: ${evidence.failedRequests.join(" | ")}`);
  }
  if (bridgeErrors.length > 0) {
    failures.push(
      `sandbox-reported errors: ${bridgeErrors
        .map((entry) => JSON.stringify(entry.payload))
        .join(" | ")}`,
    );
  }
  if (evidence.previewLibRequests.length === 0) {
    failures.push("no preview-lib file was requested - the import map was not exercised");
  }
  const badApi = evidence.apiResponses.filter((entry) => entry.status >= 400);
  if (badApi.length > 0) {
    failures.push(
      `the API answered with errors: ${badApi.map((entry) => `${entry.url} -> ${entry.status}`).join(", ")}`,
    );
  }
  return failures;
}

/** One-line evidence summary, printed whether the run passes or fails. */
function summarize(evidence: RunEvidence): string {
  const consoleErrors = evidence.console.filter((entry) => entry.type === "error");
  return [
    `mode=${evidence.negative ? "negative" : "positive"}`,
    `origin=${evidence.origin}`,
    `manifestModules=${evidence.gate?.manifestModules ?? "?"}`,
    `compiled=${evidence.gate?.compiledChars ?? "?"} chars`,
    `srcdoc=${evidence.gate?.srcdocChars ?? "?"} chars`,
    `cspDelivered=${evidence.deliveredPolicy !== null}`,
    `icon=${evidence.renderedIcon}`,
    `chart=${evidence.renderedChart}`,
    `tailwind=${evidence.tailwindApplied}`,
    `consoleErrors=${consoleErrors.length}`,
    `documentCspEvents=${evidence.hostViolations.length}`,
    `pageErrors=${evidence.pageErrors.length}`,
    `failedRequests=${evidence.failedRequests.length}`,
    `previewLibFiles=${new Set(evidence.previewLibRequests).size}`,
    `apiResponses=${evidence.apiResponses.length}`,
  ].join(" ");
}

async function main(): Promise<number> {
  const negative = process.argv.includes("--negative");
  if (!fs.existsSync(PREVIEW_LIBS_MANIFEST)) {
    console.error(
      `[offline-artifact] ${PREVIEW_LIBS_MANIFEST} is missing - run \`bun run build:preview-libs\` first`,
    );
    return 1;
  }

  const packagedCsp = readPackagedCsp();
  const policy = negative ? policyWithoutP4bTokens(packagedCsp) : packagedCsp;
  const port = await allocateFreePort();
  const origin = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tbai-offline-artifact-"));
  const child = startBackend(port, dataDir);
  const serverLog: string[] = [];
  child.stdout?.on("data", (chunk: Buffer) => serverLog.push(chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => serverLog.push(chunk.toString()));

  try {
    await waitForBackend(origin, child);
    console.log(`[offline-artifact] backend ready at ${origin} (temp DATA_DIR ${dataDir})`);

    const harnessJs = await buildHarnessBundle();
    console.log(`[offline-artifact] harness bundle ${harnessJs.length} chars`);

    const evidence = await observe({ origin, policy, harnessJs, negative });
    console.log(`[offline-artifact] ${summarize(evidence)}`);

    const failures = assess(evidence);
    if (failures.length > 0) {
      for (const failure of failures) console.error(`[offline-artifact] FAIL ${failure}`);
      for (const entry of evidence.console.slice(0, 20)) {
        console.error(`[offline-artifact] console ${entry.type}: ${entry.text}`);
      }
      return 1;
    }
    if (negative) {
      console.log(
        "[offline-artifact] PASS (negative): without the P4b script-src tokens the artifact was blocked and CSP violations were observed",
      );
    } else {
      console.log(
        "[offline-artifact] PASS: browser half rendered offline under the packaged CSP with zero console/CORS/CSP errors",
      );
      console.log(
        "[offline-artifact] OPEN: packaged WebView2 half - `bun run verify:packaged-origin` (G1 gate; tauri-driver + msedgedriver not installed)",
      );
    }
    return 0;
  } catch (error) {
    const tail = serverLog.join("").split(/\r?\n/).slice(-40).join("\n");
    console.error(`[offline-artifact] FAIL ${errorMessage(error)}`);
    if (tail.trim().length > 0) console.error(`[offline-artifact] backend log tail:\n${tail}`);
    return 1;
  } finally {
    if (child.pid !== undefined) {
      const stopped = stopProcessTree(child.pid);
      if (!stopped.confirmed) {
        console.error(`[offline-artifact] backend did not stop: ${stopped.errors.join("; ")}`);
      }
    }
    try {
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      console.error(`[offline-artifact] could not remove ${dataDir}: ${errorMessage(error)}`);
    }
  }
}

if (import.meta.main) {
  process.exit(await main());
}
