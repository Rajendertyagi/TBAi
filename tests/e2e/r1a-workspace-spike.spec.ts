/**
 * R1a feasibility measurements in real Chromium: dual-level tabs across parked
 * contexts, standalone scoping, split groups, stream continuity, draft
 * materialization, focus isolation, restart restore, and the approved
 * performance thresholds.
 *
 * The harness page is bundled from `tests/e2e/r1a-workspace-spike/entry.tsx`
 * and served via route interception; `web/src` is untouched.
 */
import { spawnSync } from "node:child_process";
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const SPEC_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SPEC_DIR, "..", "..");
const ENTRY = path.join(SPEC_DIR, "r1a-workspace-spike", "entry.tsx");
const OUT_DIR = path.join(REPO_ROOT, "tests", ".artifacts", "r1a-workspace-spike");

// Approved thresholds (docs/2026-12-21-r1a-workspace-architecture-feasibility-slice-plan.md §6).
const SWITCH_P95_MS = 250;
const SWITCH_MAX_MS = 500;
const DOM_PER_CONTEXT = 1000;
const DOM_TOTAL = 6000;
const HEAP_MB = 120;
const BROWSER_RSS_MB = 1400;
const IDLE_CPU_PCT = 5;

interface ContextState {
  visible: boolean;
  domNodes: number;
  groups: number;
  groupsDetail: string[][];
  tabBars: number;
  tabs: number;
  panels: string[];
}
interface HarnessState {
  contexts: Record<string, ContextState>;
  hosts: Array<{
    context: string;
    conversationId: string;
    draftId: string;
    folder: string;
    browserProfile: string;
    runtimeId: string;
    streamed: string;
  }>;
  mounts: Record<string, number>;
  unmounts: Record<string, number>;
  domNodes: number;
  heapMb: number;
  rects: Record<string, { width: number; height: number } | null>;
}

declare global {
  interface Window {
    __r1a: {
      switchContext(context: string): void;
      switchMeasured(context: string): Promise<number>;
      appendStream(conversationId: string, delta: string): void;
      split(context: string, chatId: string): void;
      activate(context: string, panelId: string): void;
      materializeDraft(): void;
      serialize(): Record<string, unknown>;
      restart(layouts: Record<string, unknown>): void;
      activeChatOf(context: string): string | undefined;
      state(): HarnessState;
    };
  }
}

test.beforeAll(() => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const result = spawnSync(
    process.execPath,
    ["build", ENTRY, "--target=browser", "--outdir", OUT_DIR, "--minify"],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(
      `bun build of R1a harness failed (exit ${result.status}):\n${result.stdout}\n${result.stderr}`,
    );
  }
});

const HTML_SHELL = [
  "<!doctype html>",
  '<html><head><meta charset="utf-8"><title>R1a harness</title>',
  '<link rel="stylesheet" href="/r1a-workspace-spike/entry.css"></head>',
  '<body style="margin:0"><div id="root"></div>',
  '<script type="module" src="/r1a-workspace-spike/entry.js"></script>',
  "</body></html>",
].join("\n");

async function openHarness(page: Page): Promise<void> {
  await page.route("**/r1a-workspace-spike/**", async (route) => {
    const url = new URL(route.request().url());
    const base = path.basename(url.pathname);
    if (base === "" || base === "r1a-workspace-spike") {
      await route.fulfill({ contentType: "text/html", body: HTML_SHELL });
      return;
    }
    const filePath = path.join(OUT_DIR, base);
    if (!fs.existsSync(filePath)) {
      await route.fulfill({ status: 404, body: `missing asset: ${base}` });
      return;
    }
    await route.fulfill({
      contentType: base.endsWith(".js")
        ? "text/javascript"
        : base.endsWith(".css")
          ? "text/css"
          : "application/octet-stream",
      body: fs.readFileSync(filePath),
    });
  });
  await page.goto("/r1a-workspace-spike/");
  await page.waitForFunction(() => Boolean(window.__r1a));
  // Real geometry requires a real viewport; the harness fills it.
  await page.waitForTimeout(500);
}

const state = (page: Page) => page.evaluate(() => window.__r1a.state());

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)]!;
}

function processStats(): { browserMb: number; browserCpu: number; serverCpu: number } {
  const ps = (command: string) =>
    Number(
      execSync(`powershell -NoProfile -Command "${command}"`, {
        encoding: "utf8",
        timeout: 30_000,
      }).trim(),
    ) || 0;
  const browserMb =
    ps(
      "(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*ms-playwright*' } | ForEach-Object { (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue).WorkingSet64 } | Measure-Object -Sum).Sum",
    ) /
    1024 /
    1024;
  const browserCpu = ps(
    "(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*ms-playwright*' } | ForEach-Object { (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue).CPU } | Measure-Object -Sum).Sum",
  );
  const serverCpu = ps(
    "(Get-Process -Id (Get-NetTCPConnection -LocalPort 3101 -State Listen).OwningProcess).CPU",
  );
  return { browserMb, browserCpu, serverCpu };
}

test("dual-level model: one visible context, one tab bar per group, split groups allowed, no duplicate navigation", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openHarness(page);
  let s = await state(page);

  expect(s.contexts.chats!.visible).toBe(true);
  expect(s.contexts["project:A"]!.visible).toBe(false);
  expect(s.contexts["project:B"]!.visible).toBe(false);
  // The Chats context: one group/tab bar holding all standalone chats + draft.
  expect(s.contexts.chats!.groups).toBe(1);
  expect(s.contexts.chats!.tabBars).toBe(1);
  expect(s.contexts.chats!.panels.sort()).toEqual([
    "chat:draft:1",
    "chat:s1",
    "chat:s2",
    "chat:s3",
  ]);
  expect(s.hosts.filter((h) => h.context === "chats").length).toBe(4);

  // A legitimate split adds a group with its own tab bar; each panel still
  // has exactly one owning group (no duplicated navigation).
  await page.evaluate(() => window.__r1a.split("project:A", "chat:project:A:2"));
  s = await state(page);
  expect(s.contexts["project:A"]!.groups).toBe(3);
  expect(s.contexts["project:A"]!.tabBars).toBe(3);
  const owners = s.contexts["project:A"]!.groupsDetail.flat();
  expect(new Set(owners).size).toBe(owners.length);
  expect(s.contexts["project:A"]!.groupsDetail.filter((g) => g.length > 0).length).toBe(3);

  // Every Dockview tab lives inside a Dockview tab bar; there is no separate
  // window-level chat strip.
  expect(await page.locator('[data-testid="window-chat-strip"]').count()).toBe(0);
  const outside = await page.evaluate(
    () =>
      [...document.querySelectorAll(".dv-tab")].filter((tab) => !tab.closest(".dv-tabs-container"))
        .length,
  );
  expect(outside).toBe(0);
});

test("standalone chats share the presentation layout only - folder, browser and runtime identities stay independent", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openHarness(page);
  const s = await state(page);
  const standalone = s.hosts.filter((h) => h.context === "chats" && h.conversationId !== "draft");
  expect(standalone.map((h) => h.folder).sort()).toEqual([
    "workspace/chats/s1",
    "workspace/chats/s2",
    "workspace/chats/s3",
  ]);
  expect(standalone.map((h) => h.browserProfile).sort()).toEqual([
    "profile-s1",
    "profile-s2",
    "profile-s3",
  ]);
  expect(standalone.map((h) => h.runtimeId).sort()).toEqual([
    "runtime-s1",
    "runtime-s2",
    "runtime-s3",
  ]);
  expect(s.contexts.chats!.groups).toBe(1);
});

test("stream continuity across context switches with zero remounts and zero lost tokens", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openHarness(page);
  const before = await state(page);
  await page.evaluate(async () => {
    window.__r1a.appendStream("s2", "token-1 ");
    window.__r1a.switchContext("project:A");
    window.__r1a.appendStream("s2", "token-2 ");
    window.__r1a.switchContext("project:B");
    window.__r1a.appendStream("s2", "token-3");
    window.__r1a.switchContext("chats");
  });
  const after = await state(page);
  const host = after.hosts.find((h) => h.context === "chats" && h.conversationId === "s2")!;
  expect(host.streamed).toBe("token-1 token-2 token-3");
  expect(after.mounts["chats:s2"]).toBe(1);
  expect(after.unmounts["chats:s2"] ?? 0).toBe(0);
  // No other chat host remounted across the switches either.
  for (const [key, count] of Object.entries(before.mounts)) {
    expect(after.mounts[key]).toBe(count);
  }
});

test("approved performance thresholds: switch latency, DOM, heap", async ({ page }) => {
  test.setTimeout(180_000);
  await openHarness(page);
  // Warm up.
  for (const context of ["project:A", "project:B", "chats"]) {
    await page.evaluate((c) => window.__r1a.switchMeasured(c), context);
  }
  const samples: number[] = [];
  const order = ["project:A", "project:B", "chats"];
  for (let i = 0; i < 30; i++) {
    const context = order[i % order.length]!;
    samples.push(await page.evaluate((c) => window.__r1a.switchMeasured(c), context));
  }
  const p50 = percentile(samples, 50);
  const p95 = percentile(samples, 95);
  const max = Math.max(...samples);
  const s = await state(page);
  const perContext = Object.values(s.contexts).map((c) => c.domNodes);
  console.log(
    `R1A thresholds switch p50=${p50.toFixed(1)} p95=${p95.toFixed(1)} max=${max.toFixed(1)} ms; dom total=${s.domNodes} perContext=${perContext.join("/")}; heap=${s.heapMb} MB; rects=${JSON.stringify(s.rects)}`,
  );
  expect(p95).toBeLessThanOrEqual(SWITCH_P95_MS);
  expect(max).toBeLessThanOrEqual(SWITCH_MAX_MS);
  for (const nodes of perContext) expect(nodes).toBeLessThanOrEqual(DOM_PER_CONTEXT);
  expect(s.domNodes).toBeLessThanOrEqual(DOM_TOTAL);
  expect(s.heapMb).toBeLessThanOrEqual(HEAP_MB);
});

test("approved performance thresholds: idle CPU and browser working set with all contexts open", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await openHarness(page);
  await page.waitForTimeout(30_000);
  const before = processStats();
  await page.waitForTimeout(30_000);
  const after = processStats();
  const browserPct = ((after.browserCpu - before.browserCpu) / 30) * 100;
  const serverPct = ((after.serverCpu - before.serverCpu) / 30) * 100;
  console.log(
    `R1A thresholds idleCpu browser=${browserPct.toFixed(2)}% server=${serverPct.toFixed(2)}% browserWorkingSet=${after.browserMb.toFixed(0)} MB`,
  );
  expect(browserPct + serverPct).toBeLessThanOrEqual(IDLE_CPU_PCT);
  expect(after.browserMb).toBeLessThanOrEqual(BROWSER_RSS_MB);
});

test("draft materialization rebinds the same host to the originating draft without a remount", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openHarness(page);
  const before = await state(page);
  const draftHost = before.hosts.find((h) => h.draftId === "draft:1")!;
  expect(draftHost.conversationId).toBe("draft");
  await page.evaluate(() => window.__r1a.materializeDraft());
  const after = await state(page);
  const host = after.hosts.find((h) => h.draftId === "draft:1")!;
  expect(host.conversationId).toBe("created-conv");
  expect(after.mounts["chats:draft"]).toBe(1);
  expect(after.unmounts["chats:draft"] ?? 0).toBe(0);
});

test("focus isolation: tool activation or parked context never retargets the active chat", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openHarness(page);
  await page.evaluate(() => {
    window.__r1a.activate("chats", "chat:s1");
    window.__r1a.activate("chats", "chat:s2");
    window.__r1a.switchContext("project:A");
  });
  // Displaying project A legitimately activates its own chat; record it.
  const projectChat = await page.evaluate(() => window.__r1a.activeChatOf("project:A"));
  await page.evaluate(() => {
    window.__r1a.activate("project:A", "tool:project:A:files");
  });
  const s = await state(page);
  // Tool activation did not retarget either context's active chat.
  expect(await page.evaluate(() => window.__r1a.activeChatOf("chats"))).toBe("chat:s2");
  expect(await page.evaluate(() => window.__r1a.activeChatOf("project:A"))).toBe(projectChat);
  expect(s.contexts["project:A"]!.visible).toBe(true);
});

test("restart restore rebuilds every context's panels from serialized layouts", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openHarness(page);
  const before = await state(page);
  await page.evaluate(() => {
    const layouts = window.__r1a.serialize();
    window.__r1a.restart(layouts);
  });
  await page.waitForTimeout(1000);
  const after = await state(page);
  for (const context of ["project:A", "project:B", "chats"]) {
    expect(after.contexts[context]!.panels).toEqual(before.contexts[context]!.panels);
  }
  // Every chat has exactly one host after restore.
  const ids = after.hosts.map((h) => `${h.context}:${h.conversationId}`);
  expect(new Set(ids).size).toBe(ids.length);
});
