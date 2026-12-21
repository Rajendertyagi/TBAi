/**
 * R1a real-content measurement: the ACTUAL application workspace with six real
 * Direct chat panels, real Dockview hosts and the real runtime, loaded with
 * representative multi-turn transcripts. Opt-in because it is a measurement,
 * not a correctness gate: set TBAI_E2E_R1A=1.
 *
 * It records DOM nodes per panel, JS heap, tab-switch latency, idle CPU,
 * browser/server working set and screenshots, and asserts the same approved
 * R1a thresholds as the harness spec.
 */
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { seedConversation, type SeededConversation } from "./helpers/seedConversation.ts";

const RUN = process.env.TBAI_E2E_R1A === "1";
const OUT_DIR = "D:\\Coding\\OpenCode\\user\\tmp\\opencode\\r1a-real-content";
const THRESHOLDS = {
  switchP95Ms: 250,
  switchMaxMs: 500,
  domPerPanel: 1000,
  heapMb: 120,
  browserRssMb: 1400,
  idleCpuPct: 5,
};

async function addToSharedTabs(request: APIRequestContext, ids: string[]): Promise<void> {
  for (const id of ids) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const prefsRes = await request.get("/api/preferences");
      expect(prefsRes.ok()).toBe(true);
      const prefs = (await prefsRes.json()) as { revision: number };
      const res = await request.post("/api/preferences/tabs/open", {
        data: { baseRevision: prefs.revision, conversationId: id, kind: "chat" },
      });
      if (res.status() === 409) continue;
      expect(res.ok()).toBe(true);
      break;
    }
  }
}

/** Add a multi-turn transcript so panels hold representative content. */
async function seedTranscript(
  request: APIRequestContext,
  conversation: SeededConversation,
  turns: number,
): Promise<void> {
  let parentId: string | null = null;
  for (let i = 0; i < turns; i++) {
    for (const role of ["user", "assistant"] as const) {
      const id = `${role}-${i}-${conversation.id}`;
      const text =
        role === "user"
          ? `Question ${i + 1}: how does the workspace keep my streaming chat alive while I switch tabs?`
          : `Answer ${i + 1}: the chat host stays mounted and the runtime keeps the stream open; ` +
            "the visible panel only changes. ".repeat(12);
      const res = await request.post(`/api/conversations/${conversation.id}/messages`, {
        data: {
          message: {
            id,
            parent_id: parentId,
            format: "ai-sdk/v6",
            content: { role, parts: [{ type: "text", text }] },
          },
        },
      });
      expect(res.ok()).toBe(true);
      parentId = id;
    }
  }
}

function processStats(): { browserMb: number; browserCpu: number; serverCpu: number } {
  const ps = (command: string) =>
    Number(
      execSync(`powershell -NoProfile -Command "${command}"`, {
        encoding: "utf8",
        timeout: 30_000,
      }).trim(),
    ) || 0;
  return {
    browserMb:
      ps(
        "(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*ms-playwright*' } | ForEach-Object { (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue).WorkingSet64 } | Measure-Object -Sum).Sum",
      ) /
      1024 /
      1024,
    browserCpu: ps(
      "(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*ms-playwright*' } | ForEach-Object { (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue).CPU } | Measure-Object -Sum).Sum",
    ),
    serverCpu: ps(
      "(Get-Process -Id (Get-NetTCPConnection -LocalPort 3101 -State Listen).OwningProcess).CPU",
    ),
  };
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

async function openPanel(page: Page, id: string): Promise<void> {
  await page.goto(`/#/chat/${id}`);
  await expect(
    page.locator(`[data-testid="dockview-direct-panel"][data-conversation-id="${id}"]`),
  ).toBeVisible({ timeout: 20000 });
}

async function switchTo(page: Page, id: string): Promise<number> {
  const tab = page.locator(
    `[data-testid="dockview-workspace"] .dv-tab[data-tab-panel-id="chat:${id}"]`,
  );
  await expect(tab).toBeVisible({ timeout: 15000 });
  const started = Date.now();
  await tab.click();
  await expect(
    page.locator(
      `[data-testid="dockview-direct-panel"][data-conversation-id="${id}"][data-visible="true"]`,
    ),
  ).toBeVisible({ timeout: 15000 });
  return Date.now() - started;
}

test("real-content baseline: six real chat panels with representative transcripts", async ({
  page,
  request,
}) => {
  test.skip(!RUN, "opt-in R1a measurement: set TBAI_E2E_R1A=1");
  test.setTimeout(300_000);
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const conversations: SeededConversation[] = [];
  for (let i = 0; i < 6; i++) {
    const conversation = await seedConversation(request, {
      title: `R1a content ${i + 1}`,
      withMessage: true,
    });
    await seedTranscript(request, conversation, 4);
    conversations.push(conversation);
  }
  await addToSharedTabs(
    request,
    conversations.map((c) => c.id),
  );
  for (const conversation of conversations) await openPanel(page, conversation.id);

  // Let all six real hosts settle, then measure.
  await page.waitForTimeout(5000);
  const metrics = await page.evaluate(() => {
    const panels = [
      ...document.querySelectorAll<HTMLElement>('[data-testid="dockview-direct-panel"]'),
    ];
    const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    return {
      docNodes: document.querySelectorAll("*").length,
      panelNodes: panels.map((panel) => ({
        id: panel.getAttribute("data-conversation-id"),
        nodes: panel.querySelectorAll("*").length,
      })),
      heapMb: Math.round((memory?.usedJSHeapSize ?? 0) / 1024 / 1024),
      visiblePanels: panels.filter((panel) => panel.getAttribute("data-visible") === "true").length,
    };
  });

  const switchSamples: number[] = [];
  for (const conversation of conversations)
    switchSamples.push(await switchTo(page, conversation.id));
  for (const conversation of [...conversations].reverse())
    switchSamples.push(await switchTo(page, conversation.id));
  const p95 = percentile(switchSamples, 95);
  const max = Math.max(...switchSamples);

  // Idle CPU over 30 s after a 60 s settle (long enough for post-open work to finish).
  await page.waitForTimeout(60_000);
  const cpuBefore = processStats();
  await page.waitForTimeout(30_000);
  const cpuAfter = processStats();
  const browserPct = ((cpuAfter.browserCpu - cpuBefore.browserCpu) / 30) * 100;
  const serverPct = ((cpuAfter.serverCpu - cpuBefore.serverCpu) / 30) * 100;

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT_DIR, "real-content-1280x720.png") });

  console.log(
    `R1A realContent panels=${metrics.panelNodes.length} visible=${metrics.visiblePanels} docNodes=${metrics.docNodes} panelNodes=${metrics.panelNodes.map((p) => p.nodes).join("/")} heap=${metrics.heapMb}MB switch p95=${p95} max=${max} ms idleCpu browser=${browserPct.toFixed(2)}% server=${serverPct.toFixed(2)}% browserWorkingSet=${cpuAfter.browserMb.toFixed(0)}MB`,
  );

  expect(metrics.panelNodes.length).toBe(6);
  expect(metrics.visiblePanels).toBe(1);
  for (const panel of metrics.panelNodes)
    expect(panel.nodes).toBeLessThanOrEqual(THRESHOLDS.domPerPanel);
  expect(metrics.heapMb).toBeLessThanOrEqual(THRESHOLDS.heapMb);
  expect(p95).toBeLessThanOrEqual(THRESHOLDS.switchP95Ms);
  expect(max).toBeLessThanOrEqual(THRESHOLDS.switchMaxMs);
  expect(browserPct + serverPct).toBeLessThanOrEqual(THRESHOLDS.idleCpuPct);
  expect(cpuAfter.browserMb).toBeLessThanOrEqual(THRESHOLDS.browserRssMb);
});
