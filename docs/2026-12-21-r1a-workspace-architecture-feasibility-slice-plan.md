# R1a slice plan - workspace architecture feasibility validation (Dockview chat-panel lifetime, dual-level tabs)

Status: **PREPARED - NOT APPROVED / NOT STARTED**.  
Decision: GO for R0. **R1a requires owner approval after R0 review.**  
Parent plan (single authoritative plan): `docs/2026-12-20-project-workspace-phased-plan-v2.md` (R1a, §3.2).  
R0 evidence: `docs/2026-12-21-r0-baseline-evidence.md` (CI green on `3d2231d`, run 50854765879, plus measured baseline).

## 1. Owner / role

- Owner: maintainer (approval + final accept/reject).
- Execution: coding agent only after explicit owner approval of this slice.
- Review: independent audit against primary evidence (actual diff, running proof, tests that catch the failure).

## 2. Goal (what R1a proves)

Validate the reconciled dual-level tab architecture before any product-behavior migration:

- **Top level (window chrome):** project names + one `Chats` entry; selecting switches the entire workspace context.
- **Lower level (Dockview inside the displayed context):** chat threads in the chat group's tab bar (custom tab component); Browser/Files/File Viewer/other workspace panels in their docked groups.
- **Browser page tabs** remain native browser navigation inside the Browser panel, never workspace tabs.
- Chat-panel survival across Project A, Project B and the `Chats` top tab using installed Dockview 8.9.1 public APIs with actual chat hosts plus real live Direct/OpenCode turns and the draft alias.
- **Standalone navigation across contexts** with no duplicate runtime ownership and no duplicate navigation: under `Chats`, all open standalone conversations + the unsent draft are panels in ONE `Chats` context layout; selecting a lower tab activates that panel without a layout swap or a second strip; `Chats` <-> project switching keeps one visible lower strip and one host per conversation.
- Exactly one visible lower chat navigation surface, and it is Dockview's own group tab bar - no redundant custom tab system.
- Confirm the hoisted `RightPanel` / tool-panel migration gate remains closed (R1a is chat-panel lifetime only; tools are not migrated).

## 3. Entry criteria (must be true before starting)

- R0 baseline classified and recorded (done: `docs/2026-12-21-r0-baseline-evidence.md`).
- Mandatory CI gates green on current HEAD (done: run 50854765879).
- Owner approves this R1a slice after R0 review.
- Work runs in an isolated worktree/branch slice; no product-behavior changes merged without passing the gate.
- No new dependency additions (Dockview 8.9.1 already installed). No private Dockview API poking.
- Numeric thresholds below are approved (and idle-CPU baseline recorded) before the measurement run.

## 4. Non-goals / hard limits

- No product feature implementation in the main app.
- No tool-panel Dockview migration (RightPanel stays hoisted; gate preserved).
- No Office/PDF/terminal/file-tree package work.
- No weakening tests, no gate waiver.
- No `React 19 <Activity mode="hidden">` around live chat Dockview contexts (parking rule: `inset-0` + `visibility: hidden`).

## 5. Spike method (isolated)

An isolated spike harness/test surface under workspace tests (DOM + real-browser e2e), using real chat host components/controllers where feasible and instrumented lifecycle counts.

Required scenarios:
1. **Dual-level contract:** top strip switches project A / project B / `Chats`; the lower chat strip inside the displayed context is the Dockview group tab bar with a custom tab component; exactly one visible lower chat strip at all times.
2. **Standalone family:** 3 standalone conversations + draft in the `Chats` context; selecting each lower tab activates its panel in the same layout (no layout swap, no second strip); inactive chats stay mounted.
3. **Standalone navigation across contexts:** `Chats` -> project A -> `Chats`; assert one visible strip, one host per conversation, no remount on visibility-only changes, no cross-context state.
4. Split/move groups; hide/show; no remount on visibility-only changes.
5. First-send draft materialization (draft alias) binds to the originating draft; no duplicate creation.
6. Real live Direct streaming turn survives scope switch/split/hide-show (zero lost tokens, no remount), including a background stream continuing while another context is displayed.
7. Real live OpenCode turn survives the same transitions (or explicitly record a blocking gap with evidence).
8. Dirty document placeholder, route/focus, reopen, restart/restore.
9. Browser panel opened beside chat: its page tabs stay inside the Browser panel and never appear as workspace chat tabs.
10. 6 open chat panels measurement (3 across three project contexts + 3 standalone in `Chats`) with parked top-level contexts.

## 6. Numeric pass/fail thresholds (recommended from the measured R0 baseline; approve before measuring)

Measured baseline on this machine (2026-12-21, Chromium headless via the E2E server, 1280x720 unless noted; details in `docs/2026-12-21-r0-baseline-evidence.md`):

- Browser process tree working set (one page, one active chat): **854 MB**; server process: **105 MB**.
- Page JS heap: **21 MB** (chat loaded) -> **36.3 MB** (after a ~2.8k-char streamed reply); DOM nodes **452 -> 827**.
- Chat tab switch: **96 / 97 ms**; route switch chat -> settings -> chat: **85 / 30 ms** (workspace host identity kept).
- Stub stream: first chunk **156 ms**, full reply **1021 ms**; welcome FCP **660 ms**, ready **810 ms**.
- Web build: **3.23-4.16 s**; largest chunk **3,144.25 kB (874.83 kB gzip)**.

Recommended thresholds (owner must approve; R1a fails if any is exceeded):

| Metric | Threshold | Basis |
|---|---|---|
| Token loss during live stream across switch/split/hide-show | **0** | correctness, not tunable |
| Chat host remounts on visibility-only changes / scope switches | **0** | correctness, not tunable |
| Visible lower chat navigation strips | **exactly 1** | architecture contract |
| Context-switch latency (user action -> target visible/interactive) | **p95 <= 250 ms, max <= 500 ms** | measured 96-97 ms tab, 30-85 ms route; ~2.5x headroom for a loaded runner |
| DOM nodes per parked context | **<= 1,000**, total **<= 6,000** for 6 open chat panels | measured 827 for one active chat with a long reply; parked contexts pause expensive viewers |
| Page JS heap, 6 open chat panels | **<= 120 MB** | measured 36.3 MB for one active; allows ~14 MB incremental per extra parked context |
| Browser process tree working set, 6 open chat panels | **<= 1,400 MB** | measured 854 MB single-context; allows ~110 MB per extra parked context |
| Server process working set | **<= 250 MB** | measured 105 MB idle |
| Idle CPU, 6 parked contexts (60 s settle, 30 s sample) | **<= 5% of one core total**, and each parked context **<= 1%** | APPROVED 2026-12-21: single-context idle measured 0.42% browser + 0.16% server; 6 real chat panels measured ≈0% after a 60 s settle (a 15 s settle showed 4.79% browser because post-open work was still running, so 60 s is the approved method) |

Measurement machine/method: Windows 11, Bun 1.5.0, Chromium headless via Playwright, isolated E2E server/data dir; JS heap `performance.memory`, DOM `document.querySelectorAll('*').length`, process working set via PowerShell on the owning PIDs, latency by timestamps around the user action and the target-visible assertion, token loss by comparing streamed text to the stub's expected text, remounts by host mount counters.

## 7. Verification gate (exact commands / proof)

Minimum (report actual exit codes/counts):
- `bun run typecheck`
- `bun run lint`
- `bun run format:check`
- Targeted DOM spike tests: `bun test --isolate --preload ./tests/setup/dom-preload.ts tests/dom/workspace/<r1a-spike>.test.tsx`
- Targeted e2e (real browser): extend/run `tests/e2e/workspace/dockview-workspace.spec.ts` (or a dedicated R1a e2e) with identity + streaming + standalone-navigation assertions.
- Existing workspace tests touching Dockview/chat tabs remain green.
- Readiness coverage carried from R0 correction: re-audit real-runtime liveness/readiness probes for one-shot timeout races before adding new ones; positive probes bounded/retried, post-kill negative probes single-shot with an explicit timing contract.

Real-runtime proof required (not stub-only): live Direct turn + live OpenCode turn through actual chat hosts during the transitions, with evidence (trace/video/log + DOM identity assertions).

## 8. Rollback

- Revert the slice commit(s) / discard the spike worktree branch. No product behavior merged.
- Stop processes started for measurement.
- No persisted schema/data migrations. Spike-written layout keys must be test-isolated; never mutate user layout keys.
- If R1a fails, document why and recommend the owner-approved fallback in §3.2; do not introduce another tool Dockview.

## 9. Deliverables

- R0 evidence: `docs/2026-12-21-r0-baseline-evidence.md`.
- This R1a slice plan (prepared).
- After approval+execution: spike report with exact package versions, commands/screenshots/measurements, pass/fail per threshold, and a recommendation (preferred design pass / fallback with evidence).

## 10. Approval boundary

- **GO for R0** (recorded).
- **R1a requires owner approval after R0 review.** Do not start execution until approved. Approval to run R1a is not a waiver of any mandatory gate.
