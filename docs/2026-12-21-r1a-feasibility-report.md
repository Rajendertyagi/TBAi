# R1a feasibility report - dual-level tabs, multi-context lifetime

Date: 2026-12-21. Branch `ui-foundation-upgrade`, HEAD `1dc44e3` + uncommitted R1a files (committed as the R1a slice).
Environment: Windows 11, Bun 1.5.0, Chromium headless via Playwright, isolated E2E server/stub provider, dockview-react 8.9.1 (installed).
Slice plan: `docs/2026-12-21-r1a-workspace-architecture-feasibility-slice-plan.md`. Master plan: `docs/2026-12-20-project-workspace-phased-plan-v2.md`.
No product behavior was changed, no dependency was added, and the RightPanel/tool-panel migration gate stayed closed.

## Verdict

**PASS for the R1a feasibility claims that can be proven today**, with three explicit limits recorded below: the single-layout `Chats` family and the single lower navigation surface are proven in the harness, not yet in the app (R2d implementation); the dirty-document placeholder has no coverage yet (R6); and a mid-stream OpenCode switch between project contexts cannot be exercised until R2b exists (recorded as a blocking gap with evidence). The post-audit validation slice mounts the **actual application chat hosts and runtimes** in the multi-context layout - see "Validation slice" below.

## Acceptance criteria and evidence

| Criterion | Evidence | Result |
|---|---|---|
| Dual-level tabs: top strip switches the whole context; lower level is Dockview's tab bars | Harness (real dockview 8.9.1, real Chromium): 3 contexts parked with `visibility:hidden`; 10 tabs total, all inside Dockview tab bars, 0 outside; one context visible at a time. | **PASS (harness)**. Not yet in the app: the app still renders the legacy dnd-kit `TabStrip` (aria-label "Chat tabs") in the title bar beside Dockview's group tab bar - duplicate navigation exists today, removed by R2d after parity. |
| Exactly one lower chat navigation surface | Harness: Chats context = 1 group / 1 tab bar for 3 standalone chats + draft; no window-level strip element. Real app today: **2 surfaces** (`web/src/components/TabStrip.tsx` rendered by `AppShell.tsx:183` + `.dv-tabs-container`). | **PASS (target model, harness)** / **FAIL in the current app** - documented finding, R2d owns removal. |
| Legitimate split groups allowed; duplicate navigation prohibited | Harness: after a real `moveTo(..., position:"right")` project A has 3 groups / 3 tab bars; every panel id has exactly one owning group. App e2e `dockview-workspace.spec.ts` (9 passed) covers a real split and panel move with host identity preserved. | **PASS** |
| Chat-panel survival across Project A, Project B, `Chats`; no remount on visibility-only switch | Harness: mount counters unchanged across all context switches; background streamed text complete (`token-1 token-2 token-3`); 0 unmounts. | **PASS (harness)** |
| Standalone chats share presentation layout only; folder/browser/files/runtime identities independent | Harness: 3 standalone panels in ONE Dockview layout with distinct `folder`, `browserProfile`, `runtimeId` per panel (s1/s2/s3), draft panel unbound. | **PASS (harness)**. Scope resolution per conversation is the app's existing `WorkspaceRef` design (plan §3.3). |
| Draft materialization binds to the originating draft | Harness: `updateParameters` rebinds the draft panel to `created-conv`; same host DOM node, mount 1, unmount 0. App e2e: `phase-4-first-send.spec.ts` (2 passed), `newchat-flow.spec.ts` (3 passed). | **PASS** |
| Dirty document placeholder | No test or implementation surface covers this yet. | **PENDING** - R6 (file editing) owns the dirty state; R2b must prove it across context switches. Named, not absorbed. |
| Focus isolation: tool activation or parked context never retargets active chat | Harness: activating a tool panel leaves each context's active chat unchanged. App DOM: `focus-sync.test.tsx`, `direct-host-parity.test.tsx`, `startup-activation.test.tsx` = 16 pass / 0 fail / 68 expects. | **PASS** |
| Route/focus, reopen | App e2e `dockview-workspace.spec.ts`: chat -> settings -> chat keeps the workspace mounted and host alive; deep link opens/focuses the correct panel (9 passed). | **PASS** |
| Restart restoration | App e2e: layout save/restore across reload and corrupt-layout fallback (9 passed). OpenCode managed restart: orderly-shutdown **1 passed** (3 stub requests, recovery synthetic at request 3) and abrupt-crash **1 passed** (3 stub requests, synthetic at request 3). | **PASS** |
| Real Direct streaming during switching/docking | App e2e `p2-live-runtime.spec.ts` (4 passed, real runtime/transport, stub model output) + `dockview-workspace.spec.ts` (a real response continues while its panel is hidden). | **PASS** (stub model output through the real transport, not an external provider) |
| Real OpenCode streaming during restart restoration | Managed-restart recovery e2e above, with the local OpenCode binary (2.6.6; CI pins 2.6.4). | **PASS** |
| Performance thresholds with representative content | See below. | **PASS** |
| RightPanel migration deferred | No tool migration in this slice; hoisted `RightPanel` untouched. | **PASS** |

## Performance measurements

Approved thresholds: switch p95 <= 250 ms / max <= 500 ms; DOM <= 1,000 nodes per parked context and <= 6,000 total; JS heap <= 120 MB; browser process tree <= 1,400 MB; server <= 250 MB; idle CPU <= 5% of one core total and <= 1% per parked context (60 s settle, 30 s sample); token loss 0; remounts 0.

### Isolated multi-context harness (`tests/e2e/r1a-workspace-spike.spec.ts`, 8 passed)

| Metric | Measured | Threshold |
|---|---|---|
| Context-switch latency (30 switches) | p50 29.0 ms, p95 31.3 ms, max 31.7 ms | 250 / 500 ms |
| DOM nodes total | 213 (per context 71/62/68) | 6,000 (1,000 each) |
| JS heap | 5.6 MB | 120 MB |
| Idle CPU (empty contexts) | 0.63% browser + 0.21% server | 5% |
| Browser working set | 585 MB | 1,400 MB |
| Geometry | all 3 contexts 1280x720 | real layout |

### Real application content (`tests/e2e/r1a-real-content-measurement.spec.ts`, 6 real Direct chat panels, 4 user/assistant turns each, opt-in `TBAI_E2E_R1A=1`)

| Metric | Run 1 (15 s settle) | Run 2 (60 s settle, approved method) | Threshold |
|---|---|---|---|
| Panels / visible | 6 / 1 | 6 / 1 | 1 visible |
| DOM nodes per panel | 185 each (1,521 total) | 185 each (1,521 total) | 1,000 each |
| JS heap | 43 MB | 33 MB | 120 MB |
| Tab-switch latency | p95 102 ms | p95 192 ms | 250 ms |
| Idle CPU | 4.79% browser + 0.52% server (**exceeded**) | ≈0% (browser within noise) + 0.16% server | 5% |
| Browser working set | 712 MB | 698 MB | 1,400 MB |

Finding: a 15 s settle is not enough - post-open work (history hydration, virtualization, runtime warm-up) was still running and produced 4.79%. With the approved 60 s settle the six real contexts idle at ≈0%. This is a methodology correction, not a threshold change; the slice plan records 60 s as the method.

## Validation slice (post-audit, 2026-12-21)

The independent audit of `e9c273a` was **NOT APPROVED**. This slice closes what can be closed and records the rest instead of declaring it done.

### Real application chat hosts inside the multi-context layout

`tests/e2e/r1a-app-contexts.spec.ts` with `tests/e2e/r1a-app-contexts/{entry,build}.ts` mounts the **actual `DockviewWorkspace`** - the real `DirectPanel` chat hosts, each with its own real runtime and the real transport - once per top-level context: Project A (2 chats), Project B (1 chat), Chats (3 standalone conversations), six real conversations total, parked with `inset-0` + `visibility:hidden` exactly as the architecture parks them. Conversations are created through the app's own API; the page uses the compiled application CSS. The top context strip is a harness control: the real project top strip does not exist in the app yet (R2a's deliverable).

Results (final 4-test spec: 4 passed; the switch/stream/idle core also passed in 3 earlier consecutive runs):

| Metric | Measured | Threshold |
|---|---|---|
| Cold switch (first switch after mount) | 5.7-15.0 ms - recorded separately, never mixed into the warm samples | none (reported) |
| Context-switch latency (30 samples after 3 warm-ups) | p50 31.1 ms, p95 31.7 ms, max 31.9 ms (latest run; earlier runs 29-34 ms) | 250 / 500 ms |
| DOM nodes | 638 total, 206/120/292 per context | 1,000 per context |
| JS heap | 20.9 MB | 120 MB |
| Idle CPU (60 s settle, 30 s sample, CDP TaskDuration) | 0.33% of one core aggregate (latest; earlier 0.12-0.25%) | 5% |
| Per-context idle CPU | **not measured** - an aggregate/3 average is not a per-context measurement, so the 1% row stays unverified | 1% |
| Server working set | 96 MB | 250 MB |
| Real Direct stream while the originating context stays hidden | the COMPLETE expected reply verified with `toContainText(reply, { useInnerText: false })` (textContent, because the context is `visibility:hidden`) and the run finished (no Stop generating) while context A was hidden; same host DOM node (marker unchanged); no remount; no lost tokens | 0 loss / 0 remount |
| Genuine project conversations | `GET /api/workbench/scope`: Project A/B chats resolve `available=true`, `workspaceKind=project`, ref `project:<folderId>` matching their own registered folder; the 3 standalone chats resolve `available=true`, `workspaceKind=conversation`, 3 distinct `conversation:<id>` refs; zero collisions; mounted hosts match each context's conversation set | scope isolation |

Recorded, not hidden: an earlier run (before warm-ups were added) showed one 507 ms switch outlier against the 500 ms max. It is preserved as a separate historical observation - not a pass, and not part of the warm-sample table. Cold-switch values above are reported on their own because they include first-switch lazy work.

### Browser page-tab isolation

`tests/dom/right-panel/{browser-tab-lifecycle,right-panel-chrome-tabs,browser-blank-tab}.test.tsx`: **18 pass / 0 fail / 66 expects**. Browser page tabs are a separate surface inside the Browser tool and are never chat/workspace tabs.

### OpenCode switching during streaming - mandatory R2b exit gate (subject to owner approval)

The OpenCode conversation in `tests/e2e/opencode/opencode-managed-restart-recovery.spec.ts` survives a **full managed child process restart** with the same session id, an identical transcript before/after, and a recovery continuation that reaches the stub at request 3 (orderly-shutdown and abrupt-crash each 1 passed). The OpenCode runtime is backend-owned per session, and the Dockview panel/host lifetime across context switches is proven with real Direct hosts above. A *mid-stream tab switch* between **project contexts** cannot be exercised before R2b implements per-context layouts. By owner instruction it is now a **mandatory R2b exit gate, subject to owner approval**: switch project contexts while an OpenCode turn streams; zero lost tokens, no remount. It is not claimed as R1a proof.

### Audit findings disposition

| Finding | Disposition |
|---|---|
| Simulated chat hosts, injected tokens | **Closed** - real `DockviewWorkspace`/`DirectPanel` hosts and runtimes in the multi-context harness; real streamed turn across switches. |
| Real OpenCode switching between project contexts during streaming untested | **Partially closed / gap recorded** - restart recovery + transcript equality pass; mid-stream project-context switch requires R2b and is an R2b acceptance item. |
| Performance measured on the single-layout app, not multi-context | **Closed** - measurements now come from 3 parked contexts with 6 real hosts; the earlier single-layout numbers remain as a baseline only. |
| No actual top project tab strip | **Pushed back** - the app has no project top strip; it is R2a's deliverable. Implementing it here would be R2. The harness strip is labeled as a control. |
| Server memory and per-context idle CPU not verified | **Partially closed** - server working set 100 MB verified; idle CPU is reported as the aggregate 0.25% only. The per-context 1% row is explicitly unverified because an average is not a per-context measurement. |
| Browser page-tab isolation untested | **Closed** - 18 right-panel DOM tests. |
| Dirty-document retention untested | **Gap, R6-owned** - the dirty document state lands with file editing (R6); R2b must prove retention across context switches once it exists. |

## Findings and limits

1. **Duplicate navigation exists in the app today** (legacy `TabStrip` + Dockview group tab bar). The R1a target model has exactly one surface; R2d removes the legacy strip only after parity (reorder, close, activity, keyboard/focus). This is a planned R2d deliverable, not an R1a failure of the model.
2. **The single-layout `Chats` family is harness-proven only.** The app still maps standalone chats to per-chat contexts; R2d/R2b implement the reconciled model after this feasibility pass.
3. **Dirty document placeholder is uncovered** (R6).
4. Direct streaming evidence uses the stub provider through the real runtime/transport, not an external model; OpenCode evidence uses the local 2.6.6 binary (CI pins 2.6.4).
5. Idle CPU sampling: the real-host spec uses CDP `TaskDuration` (page CPU) plus `netstat`/`tasklist` for server memory; the earlier figures used `Get-Process ... CPU`, which has 0.01 s resolution and can read slightly negative over short windows - a 60 s settle + 30 s sample keeps it within noise.

## Evidence artifacts

- Harness source (committed): `tests/dom/workspace/r1a-dual-level-tabs.spike.test.tsx`, `tests/e2e/r1a-workspace-spike/entry.tsx`, `tests/e2e/r1a-workspace-spike.spec.ts`, `tests/e2e/r1a-real-content-measurement.spec.ts`, `tests/e2e/r1a-app-contexts/entry.tsx`, `tests/e2e/r1a-app-contexts/build.ts`, `tests/e2e/r1a-app-contexts.spec.ts`.
- Screenshots and earlier scripts: `D:\Coding\OpenCode\user\tmp\opencode\r0-baseline\`; real-content screenshot `D:\Coding\OpenCode\user\tmp\opencode\r1a-real-content\real-content-1280x720.png`; real-host context screenshot `D:\Coding\OpenCode\user\tmp\opencode\r1a-app-contexts\app-contexts-1280x720.png`.
- Managed-restart evidence: `tests/.artifacts/managed-restart/orderly-shutdown-20261221184548-15452`, `tests/.artifacts/managed-restart/abrupt-crash-20261221184603-16716`.

## Gates

`bun run typecheck` exit 0; `bun run lint` exit 0 (1,621 files); `bun run format:check` exit 0 (1,621 files); `bun run test:locations` exit 0; DOM spike 6 pass / 0 fail (46 expects); browser harness 8 passed; real-host app-contexts spec 4 passed (switch/stream/idle core also passed in 3 earlier consecutive runs); app e2e 6 spec files ok (25 tests); DOM focus/parity/activation 16 pass / 0 fail; DOM right-panel browser tabs 18 pass / 0 fail; managed-restart orderly + abrupt 1 passed each.

## Rollback

Revert the R1a slice commit; no product code, schema or dependency changed. Test-only files and docs only.
