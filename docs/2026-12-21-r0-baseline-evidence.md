# R0 baseline and freeze evidence — 2026-12-21

Branch: `ui-foundation-upgrade`  
HEAD (green): `3d2231d856429bb8724265f1f70b0bd5446c4c96` ("fix(layout): let the chrome clusters size the title bar instead of overflowing at large interface sizes")  
Scope: R0 baseline record per `docs/2026-12-20-project-workspace-phased-plan-v2.md` (§R0). No product feature implementation. No dependency changes.

## 1) Local branch / worktree / remote state

- Branch: `ui-foundation-upgrade...origin/ui-foundation-upgrade` (pushed; HEAD == origin after `3d2231d`).
- Local dirty/untracked work not part of this baseline (left untouched, not staged): modified `docs/TBAi-project-aware-workspace-plan-2026-12-16.md`; untracked docs/tests/screenshots including `docs/2026-12-12-mermaid-failure-handling-study.md`, `docs/2026-12-14-genui-*.md`, `docs/2026-12-15-genui-*.md`, `docs/2026-12-17-genui-mermaid-closeout-plan.md`, `docs/workspace-redesign/prototype/screenshots/`, `docs/workspace-redesign/recursive-workspace-exploration.html`, `tests/e2e/mermaid-io-probe.spec.ts`, `tests/e2e/mermaid-multi-investigate*.spec.ts`, `tests/e2e/mermaid-multi-investigate/`.
- Active implementation scope for this pass: CI stabilization only (harness/test/layout fixes) until green baseline achieved; unrelated stabilization/optimization stopped after green baseline.

## 2) Remote CI (current HEAD/state)

Green run (current HEAD): https://github.com/Rajendertyagi/TBAi/actions/runs/50854765879  
Conclusion: **success** (all required jobs green).

| Job | Conclusion | Started (UTC) | Completed (UTC) |
|---|---|---|---|
| verify | success | 2026-12-21T17:11:02Z | 2026-12-21T17:21:13Z |
| tauri | success | 2026-12-21T17:11:02Z | 2026-12-21T17:19:10Z |
| opencode-runtime | success | 2026-12-21T17:11:03Z | 2026-12-21T17:13:56Z |
| opencode-g3 | success | 2026-12-21T17:11:02Z | 2026-12-21T17:13:23Z |
| e2e | success | 2026-12-21T17:11:02Z | 2026-12-21T17:16:33Z |
| e2e-full | skipped | 2026-12-21T17:11:00Z | 2026-12-21T17:11:00Z |
| e2e-big-pickle | skipped | 2026-12-21T17:11:00Z | 2026-12-21T17:11:00Z |

Classification of the failures encountered while reaching green (current HEAD line, fixed before 50854765879):

- `E2E (orderly shutdown interrupted-turn recovery)` (run 50831581361, HEAD `1e82216`) — **harness artifact / fixture-contract mismatch**, not a TBAi recovery regression. Evidence: recovery continuation (`synthetic`, `notice: restart`) was present in the OpenCode session DB; the turn failed after a second auto-compaction because the stub only recognized first-time summary phrasing and answered a checkpoint-update prompt as ordinary text (`Compaction summary did not match the required template`). Fixed by `efb38cf` (roomy 200k stub context for the recovery runner). Verified: orderly-shutdown 3/3, abrupt-crash 1/1, completed-transcript 1/1, harness-isolation 20 pass.
- `verify` / OpenCode quarantine guard (run 50836740402, HEAD `efb38cf`) — **test timing fragility** (ordinary test failure, not quarantine issue): `waitForHttpReady > resolves when a probe is slower than the poll interval` observed 585 ms vs 500 ms bound. Fixed by `c53b7c7` (discriminating but load-tolerant bound). Verified 3x isolated.
- `opencode-runtime` / Required real-binary runtime suites (run 50840900146, HEAD `c53b7c7`) — **test-probe race under CPU contention**, not a TBAi production bug and not an OpenCode 2.6.4/2.6.6 behavior difference. Evidence: 4x parallel reproduction with CI-pinned 2.6.4 showed `TimeoutError` ~1000–1033 ms on a one-shot 1 s `GET /` while `pidAlive` was true and successful answers took ~300–950 ms. Fixed by `83403b3` (bounded retry for positive liveness; post-kill negative remains single-shot). Verified 12/12 at 4x parallel load; `test:opencode-runtime` 10/10 required suites on 2.6.4 and 2.6.6.
- `e2e` / `appearance-scaling.spec.ts:129` (run 50846157601, HEAD `83403b3`) — **real layout regression/bug exposed by interface scaling** (rem-scaled chrome clusters inside fixed-width title-bar reserves caused 16/32 px document overflow at 20/24px root). Fixed by `3d2231d` (`min-w-` floors; flex strip absorbs remainder). Verified by canonical runner: 11 passed, 0 failed.

## 3) Baseline measurements (this machine)

Environment: Windows 11 (win32), Bun 1.5.0, Vite 8.3.4 (rolldown-vite), repo at `3d2231d`.

Commands/results recorded:
- `bun --version` → `1.5.0`.
- `cd web && bun run build` → success (`✓ built in 4.16s`). Notable bundle outputs (gzip): `index-Bc_HEm-u.js` 3,144.25 kB (874.83 kB gzip), `emacs-lisp` 790.01 kB (200.31 kB gzip), `cpp` 785.54 kB (58.27 kB gzip), `chunk-FOHPRMQF` 662.08 kB (143.15 kB gzip), `en_US` 551.79 kB (197.90 kB gzip), `cytoscape.esm` 442.61 kB (140.05 kB gzip), `ChartKit` 409.68 kB (110.88 kB gzip). Build warning: some chunks > 500 kB after minification.
- `bun run typecheck` / lint / format: not re-run locally in this R0 record after the green CI run (CI verify job green on the same HEAD). Local verification was run per-fix during stabilization (recorded in commits above).

Screenshots / runtime performance measurements (startup, switching, native tab navigation, scrolling, Direct/OpenCode live turns): **not captured in this pass**. Reason: no seeded running app fixture was started for interactive measurement in this stabilization session; capturing representative screenshots/timings requires a controlled running fixture on the same machine with comparable data. This is an explicit R0 gap to close with a recorded fixture/machine method before performance claims are used as a gate.

## 4) Readiness-test coverage concern (focused correction)

Concern (recorded for focused correction, not fixed here): readiness/liveness coverage is thin and partly timing-sensitive by construction.

- Evidence from this pass: `tests/integration/opencode/opencode-ownership-runtime.test.ts` used a one-shot 1 s positive liveness probe (`descendantAlive`) that raced real OpenCode response latency under load (`83403b3` fixed by bounded retry for positive checks; post-kill negative remains single-shot by design). `tests/integration/opencode/serverManager.test.ts` had a wall-clock bound too tight for runner jitter (`c53b7c7` fixed with a discriminating/load-tolerant shape).
- Remaining gap: `tests/integration/opencode/opencode-readiness-failure.test.ts` covers only 2 hermetic readiness-failure surfaces (capabilities/session GET/POST returning 500). Real-binary/runtime readiness paths are exercised by runtime suites, but positive/negative liveness probes elsewhere should be audited for the same one-shot-under-load pattern before the next runtime flake. The recovery stub also does not recognize OpenCode's checkpoint-update summary prompt (harness gap; see pending-work doc).
- Focused correction (proposed): audit real-runtime liveness/readiness probes for one-shot timeout races; add/adjust coverage for readiness-failure surfaces and for negative post-kill checks with an explicit timing contract; keep probes discriminating but load-tolerant.

## 5) R0 exit / gate status

- Baseline classified: yes (failures encountered on the way to green were classified as harness artifact, test timing fragility, test-probe race, and real layout bug; fixes landed).
- Mandatory CI gates on current HEAD: **green** (run 50854765879).
- R0 evidence recorded: this document.
- R2+ product-behavior slices remain blocked only by plan approval/R1a sequencing as defined in the v2 plan (not by red gates).
- R1a: may be prepared; requires owner approval after R0 review (per decision: "GO for R0. R1a requires approval after R0 review").

## 6) Evidence not reproduced locally

- I did not re-run the full local `bun run verify` / full e2e matrix on this HEAD after the green CI run (CI ran it). Per-fix local verification was run as recorded above.
- Screenshots and interactive runtime performance measurements were not captured (gap noted in §3).
