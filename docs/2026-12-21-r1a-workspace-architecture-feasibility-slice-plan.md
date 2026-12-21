# R1a slice plan — workspace architecture feasibility validation (Dockview chat-panel lifetime)

Status: **PREPARED — NOT APPROVED / NOT STARTED**.  
Decision: GO for R0. **R1a requires owner approval after R0 review.**  
Parent plan: `docs/2026-12-20-project-workspace-phased-plan-v2.md` (R1a, A3.2).  
R0 evidence: `docs/2026-12-21-r0-baseline-evidence.md` (CI green on `3d2231d`, run 50854765879).

## 1) Owner / role

- Owner: maintainer (approval + final accept/reject).
- Execution: coding agent only after explicit owner approval of this slice.
- Review: independent audit against primary evidence (actual diff, running proof, tests that catch the failure).

## 2) Goal (what R1a proves)

Validate the preferred chat-panel-lifetime design from R1a/A3.2 before any product-behavior migration:

- Prove chat-panel survival across Project A, Project B and the `Chats` top tab using the installed Dockview 8.9.1 public APIs with **actual chat hosts** (not only stubs) plus real live Direct/OpenCode turns and the draft alias.
- Prove switching scope, split/move groups, hide/show, first-send draft materialization, dirty document placeholder, route/focus, reopen and restart behavior.
- Observe: runtime/transcript identity, one host/turn, no accidental close, no cross-project state.
- Prove a group's tab bar with a custom tab component can render the lower chat tabs without a second strip (tab groups are chips inside that bar, not a second strip).
- Confirm the hoisted `RightPanel` / tool-column migration remains deferred (R1a is chat-panel lifetime only).

## 3) Entry criteria (must be true before starting)

- R0 baseline classified and recorded (done: `docs/2026-12-21-r0-baseline-evidence.md`).
- Mandatory CI gates green on current HEAD (done: run 50854765879).
- Owner approves this R1a slice after R0 review.
- Work runs in an isolated worktree/branch slice; no product-behavior changes merged without passing the gate.
- No new dependency additions (Dockview 8.9.1 already installed). No private Dockview API poking.

## 4) Non-goals / hard limits

- No product feature implementation in the main app.
- No tool-panel Dockview migration (deferred per A3.2; RightPanel stays hoisted).
- No `@tailwindcss/browser` runtime addition, no Office/PDF/terminal/file-tree package work.
- No weakening tests, no waiving gates.
- No `React 19 <Activity mode="hidden">` around live chat Dockview contexts (parking rule: `inset-0` + `visibility: hidden`).

## 5) Spike method (isolated)

Implementation shape (proposed, for approval): an isolated spike harness/test surface under workspace tests (DOM + real-browser e2e), using real chat host components/controllers where feasible and instrumented lifecycle counts.

Required scenarios:
1. Two projects + Chats tab; open/switch contexts; chat host identity preserved.
2. Split/move groups; hide/show; no remount on visibility-only changes.
3. First-send draft materialization (draft alias) binds to originating draft; no duplicate creation.
4. Real live Direct streaming turn survives scope switch/split/hide-show (zero lost tokens, no remount).
5. Real live OpenCode turn survives the same transitions (or explicitly record blocking gap with evidence).
6. Dirty document placeholder, route/focus, reopen, restart/restore.
7. Custom tab component renders lower chat tabs in the group tab bar; no second strip.
8. 6 open contexts (3 projects + 3 standalone) measurement.

## 6) Numeric pass/fail thresholds (must be recorded before measuring)

R1a is not passable until these are measured on the named machine/method and recorded:

- Token loss during live Direct/OpenCode stream across switch/split/hide-show: **0**.
- Chat host remounts on visibility-only changes / scope switches: **0** (identity proof).
- Peak RSS (6 open contexts: 3 projects + 3 standalone): record value; threshold to be approved by owner before measurement run (spike must not self-approve a threshold).
- Idle CPU (6 open contexts, settled): record value; threshold approved by owner before measurement.
- DOM node count per parked context: record value; threshold approved by owner before measurement.
- Context-switch latency (user action to visible/interactive target): record p50/p95; threshold approved by owner before measurement.
- Correctness gates (binary): no accidental close, no cross-project state, one host/turn, draft materialization correct, focus not stolen by background activation.

Measurement machine/method must be named in the run record (OS, CPU/RAM, browser/runtime, build mode, fixture data, how RSS/CPU/DOM/latency/token loss were measured).

## 7) Verification gate (exact commands / proof)

Minimum (slice must report actual exit codes/counts):
- `bun run typecheck`
- `bun run lint`
- `bun run format:check`
- Targeted DOM spike tests (new/updated): `bun test --isolate --preload ./tests/setup/dom-preload.ts tests/dom/workspace/<r1a-spike>.test.tsx`
- Targeted e2e (real browser): extend/run `tests/e2e/workspace/dockview-workspace.spec.ts` (or a dedicated R1a e2e) with identity + streaming assertions.
- Existing workspace tests touching Dockview/chat tabs must remain green.

Real-runtime proof required (not stub-only): live Direct turn + live OpenCode turn through actual chat hosts during the transitions above, with evidence (trace/video/log + DOM identity assertions).

## 8) Rollback

- Revert the slice commit(s) / discard the spike worktree branch. No product behavior merged.
- Stop any processes started for measurement.
- No persisted schema/data migrations in R1a. If any localStorage/layout keys are written by a spike harness, they must be test-isolated; do not mutate user layout keys.
- If R1a fails, document why and recommend the owner-approved fallback in A3.2; do not introduce another tool Dockview.

## 9) Deliverables for R0/R1a review

- R0 evidence: `docs/2026-12-21-r0-baseline-evidence.md` (this pass).
- This R1a slice plan (prepared).
- After approval+execution: spike report with exact package versions, commands/screenshots/measurements, pass/fail per threshold, and recommendation (preferred design pass / fallback with evidence).

## 10) Approval boundary

- **GO for R0** (recorded).
- **R1a requires owner approval after R0 review.** Do not start implementation/execution until approved.
