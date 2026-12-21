# Pending work (TBAi) — 2026-12-21

Status snapshot for branch `ui-foundation-upgrade`. This file tracks pending/remaining work only; the workspace implementation plan remains separate in `docs/2026-12-20-project-workspace-phased-plan-v2.md` (and related plan docs).

## CI / stabilization (current)

- GitHub Actions run `50854765879` for HEAD `3d2231d` (`ui-foundation-upgrade`): **success** (full run green, watch exit 0).
- Stabilization fixes landed in this pass: `efb38cf` (recovery e2e harness roomy stub context), `c53b7c7` (`waitForHttpReady` slow-probe test bound), `83403b3` (ownership runtime liveness probe retry), `3d2231d` (title-bar chrome min-width floor overflow).

## Next planned step (gated)

- **R0 baseline recording** (per `docs/2026-12-20-project-workspace-phased-plan-v2.md`): classify remaining red-gate evidence with regression/environment/fixture verdicts. No R2+ product implementation while mandatory gates are red. (As of run 50854765879 there were no blocking red jobs; record/refresh the baseline evidence as R0 requires.)
- After R0/gates: proceed with workspace work in plan order.

## Planned workspace items (not started / deferred by plan)

- **F4 / R1a / R6** — `RightPanel` unmounts on hide, destroying artifact/browser state. Intentional today; handle as part of R1a/R6 workspace work, not a quick bugfix.
- **M6 / R2** — draft fallback on any project-create error. Planned R2 work.
- **R2+** — per `docs/2026-12-20-project-workspace-phased-plan-v2.md` (project-first nav, workspace slices, Dockview migration gates, etc.). Requires mandatory gates green; no plan-level waiver.

## Evidence / verification gaps

- **M8 packaged zoom/G1 and I1 e2e attribution** — still need packaged driver or signed-in CI logs for full packaged-origin proof/attribution (partially mitigated now that `gh` is authenticated and G1 passed in prior run evidence).

## Named but not absorbed (pre-existing / follow-up, not fixed here)

- Recovery stub does not recognize OpenCode's checkpoint-update summary prompt (brittle to OpenCode internal prompt text). Recovery acceptance no longer depends on compaction after `efb38cf`; any future test that compacts twice in one session could hit the same artifact.
- `EXPECTED_OPENCODE_VERSION = "2.2.6"` in `scripts/run-managed-restart-e2e.ts` is stale (CI pins 2.6.4, local binary 2.6.6). Only feeds a console line.
- At 24px root the Typography page's own scroll container can still scroll horizontally (line-height segmented control / code preview). Clipped by the page's `overflow-y-auto` container, so it does not cause document overflow; separate pre-existing squeeze issue.
- `appearance-scaling.spec.ts` overflow check can sample while `HydrateFallback` (`w-screen` = `100vw`) is still mounted; `100vw` includes scrollbar width and is inherently scrollbar-sensitive. Latent flake, not the cause of the fixed failure.

## Repo hygiene note

- Unrelated uncommitted/untracked files from other sessions may exist in the worktree (e.g. `docs/TBAi-project-aware-workspace-plan-2026-12-16.md` modified, mermaid probe docs/tests, workspace-redesign screenshots). Do not stage/revert them as part of stabilization.
