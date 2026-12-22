/**
 * R1a real-host multi-context validation: three parked contexts each hosting
 * the ACTUAL application DockviewWorkspace with real DirectPanel chat hosts and
 * real runtimes (six conversations), driven in real Chromium.
 *
 * Proves: parking/visibility switching, host identity across context switches,
 * standalone scope independence, a live streamed turn completing while its
 * context is switched away and back (zero lost tokens, zero remounts), and the
 * approved performance thresholds. Opt-in: set TBAI_E2E_R1A=1.
 */
import { spawnSync } from "node:child_process";
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { setStubStreamShape } from "./helpers/stubProvider.ts";

const RUN = process.env.TBAI_E2E_R1A === "1";
const SPEC_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SPEC_DIR, "..", "..");
const BUILD = path.join(SPEC_DIR, "r1a-app-contexts", "build.ts");
const OUT_DIR = path.join(REPO_ROOT, "tests", ".artifacts", "r1a-app-contexts");
const EVIDENCE_DIR = "D:\\Coding\\OpenCode\\user\\tmp\\opencode\\r1a-app-contexts";

type ContextKey = "project:A" | "project:B" | "chats";
const CONTEXTS: ContextKey[] = ["project:A", "project:B", "chats"];

interface HostState {
  conversationId: string | null;
  marker: string | null;
  visible: string | null;
}
interface ContextState {
  visible: boolean;
  domNodes: number;
  hosts: HostState[];
}
interface AppState {
  contexts: Record<ContextKey, ContextState>;
  docNodes: number;
  heapMb: number;
}

const readState = (page: Page) =>
  page.evaluate(() => (window as unknown as { __r1a: { state(): AppState } }).__r1a.state());

const switchTo = (page: Page, context: ContextKey) =>
  page.evaluate(
    (key) =>
      (
        window as unknown as { __r1a: { switchMeasured(k: ContextKey): Promise<number> } }
      ).__r1a.switchMeasured(key),
    context,
  );

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

/**
 * Server working set via netstat + tasklist (no PowerShell: under load its
 * startup was slower than the measurement window).
 */
function serverWorkingSetMb(): number {
  const netstat = execSync("netstat -ano", { encoding: "utf8", timeout: 30_000 });
  const line = netstat.split(/\r?\n/).find((row) => /:3101\s/.test(row) && /LISTENING/i.test(row));
  if (!line) throw new Error("no listener on 3101");
  const pid = line.trim().split(/\s+/).pop();
  const csv = execSync(`tasklist /FI "PID eq ${pid}" /FO CSV /NH`, {
    encoding: "utf8",
    timeout: 30_000,
  });
  const memKb = Number(csv.split('","')[4]?.replace(/[^\d]/g, "") ?? 0);
  return memKb / 1024;
}

test.beforeAll(() => {
  const result = spawnSync(process.execPath, [BUILD], { cwd: REPO_ROOT, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(
      `R1a app-contexts build failed (exit ${result.status}):\n${result.stdout}\n${result.stderr}`,
    );
  }
});

async function openHarness(page: Page): Promise<void> {
  page.on("pageerror", (error) => console.log("R1A PAGEERROR", error.message.slice(0, 400)));
  page.on("console", (message) => {
    if (message.type() === "error") console.log("R1A CONSOLE", message.text().slice(0, 400));
  });
  page.on("requestfailed", (request) =>
    console.log("R1A REQFAIL", request.url().slice(-120), request.failure()?.errorText),
  );
  page.on("response", (response) => {
    if (response.status() >= 400)
      console.log("R1A HTTP", response.status(), response.url().slice(-120));
  });
  // Genuine project folders for the two project contexts (project chats bind
  // a registered folder; standalone chats get their own per-chat workspaces).
  const projectsDir = path.join(OUT_DIR, "projects");
  const projectPaths = {
    projectA: path.join(projectsDir, "alpha"),
    projectB: path.join(projectsDir, "beta"),
  };
  fs.mkdirSync(projectPaths.projectA, { recursive: true });
  fs.mkdirSync(projectPaths.projectB, { recursive: true });
  const appCss = fs
    .readdirSync(path.join(REPO_ROOT, "dist", "web", "assets"))
    .filter((file) => file.endsWith(".css"))
    .map((file) => `<link rel="stylesheet" href="/r1a-app-contexts/app/${file}">`)
    .join("");
  const html = [
    "<!doctype html>",
    '<html><head><meta charset="utf-8"><title>R1a app contexts</title>',
    appCss,
    '</head><body style="margin:0"><div id="root"></div>',
    '<script type="module" src="/r1a-app-contexts/entry.js"></script>',
    "</body></html>",
  ].join("\n");
  await page.route("**/r1a-app-contexts/**", async (route) => {
    const url = new URL(route.request().url());
    const base = path.basename(url.pathname);
    if (base === "" || base === "r1a-app-contexts") {
      await route.fulfill({ contentType: "text/html", body: html });
      return;
    }
    if (url.pathname.includes("/app/")) {
      const filePath = path.join(REPO_ROOT, "dist", "web", "assets", base);
      if (!fs.existsSync(filePath)) {
        await route.fulfill({ status: 404, body: `missing app asset: ${base}` });
        return;
      }
      await route.fulfill({ contentType: "text/css", body: fs.readFileSync(filePath) });
      return;
    }
    const filePath = path.join(OUT_DIR, base);
    if (!fs.existsSync(filePath)) {
      await route.fulfill({ status: 404, body: `missing asset: ${base}` });
      return;
    }
    const contentType = base.endsWith(".js")
      ? "text/javascript"
      : base.endsWith(".css")
        ? "text/css"
        : "application/octet-stream";
    await route.fulfill({ contentType, body: fs.readFileSync(filePath) });
  });
  await page.goto(
    `/r1a-app-contexts/?projectA=${encodeURIComponent(projectPaths.projectA)}&projectB=${encodeURIComponent(projectPaths.projectB)}`,
  );
  await page.waitForFunction(
    () => Boolean((window as unknown as { __r1a?: unknown }).__r1a),
    undefined,
    { timeout: 60_000 },
  );
  await expect
    .poll(async () => (await readState(page)).docNodes, { timeout: 60_000 })
    .toBeGreaterThan(0);
  // Wait until all six real chat hosts exist.
  await expect
    .poll(
      async () => Object.values((await readState(page)).contexts).flatMap((c) => c.hosts).length,
      { timeout: 120_000 },
    )
    .toBe(6);
  // Let runtimes finish their history hydration before measuring.
  await page.waitForTimeout(5000);
}

test("real app hosts in three parked contexts: identity, scope, switch latency, DOM and heap", async ({
  page,
}) => {
  test.skip(!RUN, "opt-in R1a measurement: set TBAI_E2E_R1A=1");
  test.setTimeout(300_000);
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  await openHarness(page);

  const first = await readState(page);
  expect(first.contexts["project:A"]!.visible).toBe(true);
  expect(first.contexts["project:B"]!.visible).toBe(false);
  expect(first.contexts.chats!.visible).toBe(false);
  // Every real host is unique and present exactly once across contexts.
  const markers = Object.values(first.contexts).flatMap((c) => c.hosts.map((h) => h.marker));
  expect(markers.filter(Boolean).length).toBe(6);
  expect(new Set(markers).size).toBe(6);

  // Cold switch is recorded SEPARATELY: it includes first-switch lazy work and
  // is not compared against the warm thresholds.
  const coldSwitchMs = await switchTo(page, CONTEXTS[1]!);
  console.log(
    `R1A appContexts coldSwitch=${coldSwitchMs.toFixed(1)} ms (recorded separately, not a threshold sample)`,
  );
  // Warm-up switches absorb lazy work before the measured samples.
  for (let i = 0; i < 3; i++) await switchTo(page, CONTEXTS[i % CONTEXTS.length]!);
  const samples: number[] = [];
  for (let i = 0; i < 30; i++) {
    samples.push(await switchTo(page, CONTEXTS[i % CONTEXTS.length]!));
  }
  const after = await readState(page);
  for (let index = 0; index < CONTEXTS.length; index++) {
    const context = CONTEXTS[index]!;
    expect(after.contexts[context]!.hosts.map((h) => h.marker)).toEqual(
      first.contexts[context]!.hosts.map((h) => h.marker),
    );
  }
  // Exactly one context visible at a time.
  expect(Object.values(after.contexts).filter((c) => c.visible).length).toBe(1);

  const p95 = percentile(samples, 95);
  const max = Math.max(...samples);
  console.log(
    `R1A appContexts switch p50=${percentile(samples, 50).toFixed(1)} p95=${p95.toFixed(1)} max=${max.toFixed(1)} ms; docNodes=${after.docNodes} perContext=${CONTEXTS.map((c) => after.contexts[c]!.domNodes).join("/")} heap=${after.heapMb} MB`,
  );
  expect(p95).toBeLessThanOrEqual(250);
  expect(max).toBeLessThanOrEqual(500);
  for (const context of CONTEXTS)
    expect(after.contexts[context]!.domNodes).toBeLessThanOrEqual(1000);
  expect(after.heapMb).toBeLessThanOrEqual(120);
  await page.screenshot({ path: path.join(EVIDENCE_DIR, "app-contexts-1280x720.png") });
});

test("genuine project conversations: resolved workspace scopes are distinct and isolated", async ({
  page,
  request,
}) => {
  test.skip(!RUN, "opt-in R1a measurement: set TBAI_E2E_R1A=1");
  test.setTimeout(300_000);
  await openHarness(page);
  const harness = await page.evaluate(() => {
    const api = (
      window as unknown as {
        __r1a: {
          conversationIds: Record<string, string[]>;
          projectFolders: Record<string, { id: string; path: string } | undefined>;
        };
      }
    ).__r1a;
    return { conversationIds: api.conversationIds, projectFolders: api.projectFolders };
  });
  const scopeOf = async (id: string) => {
    const res = await request.get(`/api/workbench/scope?conversationId=${encodeURIComponent(id)}`);
    expect(res.ok()).toBe(true);
    return (await res.json()) as {
      ref: { kind: string; conversationId?: string; folderId?: string };
      workspaceKind: string;
      available: boolean;
    };
  };
  // The API returns the structured WorkspaceRef; canonicalize it for set math.
  const refKey = (ref: { kind: string; conversationId?: string; folderId?: string }) =>
    ref.kind === "project" ? `project:${ref.folderId}` : `conversation:${ref.conversationId}`;

  const standaloneRefs: string[] = [];
  for (const id of harness.conversationIds.chats!) {
    const scope = await scopeOf(id);
    expect(scope.available).toBe(true);
    expect(scope.workspaceKind).toBe("conversation");
    expect(scope.ref.kind).toBe("conversation");
    expect(scope.ref.conversationId).toBe(id);
    standaloneRefs.push(refKey(scope.ref));
  }
  const standaloneFolders = new Set(standaloneRefs);
  // No silent null-skip: all three standalone conversations must resolve.
  expect(standaloneFolders.size).toBe(3);

  const projectRefs = new Set<string>();
  for (const key of ["project:A", "project:B"] as const) {
    const projectFolderId = harness.projectFolders[key]!.id;
    for (const id of harness.conversationIds[key]!) {
      const scope = await scopeOf(id);
      expect(scope.available).toBe(true);
      expect(scope.workspaceKind).toBe("project");
      expect(scope.ref.kind).toBe("project");
      expect(scope.ref.folderId).toBe(projectFolderId);
      projectRefs.add(refKey(scope.ref));
    }
  }
  // Zero collisions between standalone and project scopes.
  for (const standaloneFolder of standaloneFolders) {
    expect(projectRefs.has(standaloneFolder)).toBe(false);
  }

  // The mounted hosts are exactly the conversations of their own context.
  const mounted = await readState(page);
  for (const context of CONTEXTS) {
    expect(new Set(mounted.contexts[context]!.hosts.map((host) => host.conversationId))).toEqual(
      new Set(harness.conversationIds[context]!),
    );
  }
  console.log(
    `R1A appContexts scopes projectA=${harness.projectFolders["project:A"]!.id} projectB=${harness.projectFolders["project:B"]!.id} standaloneFolders=${[...standaloneFolders].join(",")}`,
  );
});

test("real Direct stream completes while its originating context stays hidden", async ({
  page,
  request,
}) => {
  test.skip(!RUN, "opt-in R1a measurement: set TBAI_E2E_R1A=1");
  test.setTimeout(300_000);
  await openHarness(page);
  const reply = `${"Real host streaming across contexts. ".repeat(40)}END-OF-R1A-STREAM`;
  await setStubStreamShape(request, { text: reply, chunkChars: 32, chunkDelayMs: 25 });

  const visiblePanel = page.locator(
    '[data-testid="context-project:A"] [data-testid="dockview-direct-panel"][data-visible="true"]',
  );
  const panel = page
    .locator('[data-testid="context-project:A"] [data-testid="dockview-direct-panel"]')
    .first();
  const markerBefore = (await visiblePanel.evaluate((el) => el.getAttribute("data-r1a-marker")))!;
  expect(markerBefore).toBeTruthy();
  const composer = visiblePanel.locator("textarea").first();
  await composer.click();
  await composer.fill("stream while I switch contexts");
  await composer.press("Enter");

  // Switch AWAY and stay away: the originating context is hidden for the whole
  // completion check below.
  await switchTo(page, "project:B");
  await expect(page.getByTestId("context-project:A")).toHaveAttribute("data-active", "false");

  // The hidden host must still receive the COMPLETE expected response and
  // finish its run. textContent (useInnerText: false) is required because the
  // originating context is deliberately visibility:hidden.
  await expect(panel).toContainText(reply, { useInnerText: false, timeout: 120_000 });
  await expect(panel.getByRole("button", { name: /stop generating/i })).toHaveCount(0, {
    timeout: 60_000,
  });
  const hiddenState = await readState(page);
  const hiddenHost = hiddenState.contexts["project:A"]!.hosts[0]!;
  expect(hiddenHost.marker).toBe(markerBefore);
  expect(hiddenState.contexts["project:A"]!.visible).toBe(false);

  // Returning does not remount anything.
  await switchTo(page, "project:A");
  const state = await readState(page);
  const host = state.contexts["project:A"]!.hosts[0]!;
  console.log(
    `R1A appContexts stream completed while hidden; host marker=${host.marker} conversation=${host.conversationId} heap=${state.heapMb} MB`,
  );
  expect(host.marker).toBe(markerBefore);
});

test("idle CPU per parked context plus server working set", async ({ page }) => {
  test.skip(!RUN, "opt-in R1a measurement: set TBAI_E2E_R1A=1");
  test.setTimeout(300_000);
  await openHarness(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const taskSeconds = async () => {
    const { metrics } = (await cdp.send("Performance.getMetrics")) as {
      metrics: Array<{ name: string; value: number }>;
    };
    return metrics.find((metric) => metric.name === "TaskDuration")?.value ?? 0;
  };
  // 60 s settle is the approved method: post-open work otherwise reads as idle CPU.
  await page.waitForTimeout(60_000);
  const cpuBefore = await taskSeconds();
  await page.waitForTimeout(30_000);
  const cpuAfter = await taskSeconds();
  const serverMb = serverWorkingSetMb();
  const browserPct = ((cpuAfter - cpuBefore) / 30) * 100;
  // Aggregate only: an average (aggregate / 3) is NOT a per-context
  // measurement, so the per-context <= 1% row stays unverified until each
  // context is measured in isolation.
  console.log(
    `R1A appContexts idleCpu aggregate=${browserPct.toFixed(2)}% serverWorkingSet=${serverMb.toFixed(0)}MB`,
  );
  expect(browserPct).toBeLessThanOrEqual(5);
  expect(serverMb).toBeLessThanOrEqual(250);
});
