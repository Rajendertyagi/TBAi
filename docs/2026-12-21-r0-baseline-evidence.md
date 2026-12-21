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

Screenshots (captured 2026-12-21, headless Chromium via the E2E server, saved outside the repo at `D:\Coding\OpenCode\user\tmp\opencode\r0-baseline\`; generated artifacts are not committed):
- `welcome-1440x900.png`, `welcome-1280x720.png`, `welcome-900x700.png`
- `chat-1440x900.png`, `chat-1280x720.png`, `chat-900x700.png`

Runtime baseline (same fixture: isolated E2E server + stub provider, one active chat with a ~2.8k-char streamed reply; 1280x720 unless noted):

| Metric | Measured |
|---|---|
| Welcome surface ready | 810 ms (DCL 418 ms, load 419 ms, FCP 660 ms, DOM 397 nodes, JS heap 17.6 MB) |
| Chat context loaded | DOM 452 nodes, JS heap 21.0 MB |
| After streamed reply | DOM 827 nodes, JS heap 36.3 MB |
| Stub stream first chunk | 156 ms |
| Stub stream full reply | 1021 ms |
| Chat tab switch (A -> B / B -> A) | 96 ms / 97 ms |
| Route switch chat -> settings / back | 85 ms / 30 ms (workspace chat host identity kept: verified) |
| Server process working set | 105 MB |
| Browser process tree working set | 854 MB (all Playwright-owned processes; unrelated browsers excluded) |
| Web build | 3.23-4.16 s (warm) |
| Largest bundle | `index-Bc_HEm-u.js` 3,144.25 kB (874.83 kB gzip) |

Not captured: idle CPU of the browser tree and Direct/OpenCode *live-model* turn timings (the stub covers transport and streaming; a live provider turn needs credentials). Idle CPU is explicitly left unmeasured rather than guessed - the R1a plan marks its threshold unapproved until a single-context idle baseline is recorded. These numbers are the evidence base for the recommended R1a thresholds in `docs/2026-12-21-r1a-workspace-architecture-feasibility-slice-plan.md` §6.

## 4) Readiness-test coverage concern (focused correction)

Concern (recorded for focused correction, not fixed here): readiness/liveness coverage is narrow at the unit level and was partly timing-sensitive by construction.

- Existing coverage (verified on disk): `tests/integration/opencode/opencode-readiness-failure.test.ts` has **2 hermetic cases** (GET capabilities and POST session return 500 with an error payload); `tests/integration/opencode/serverManager.test.ts` covers the readiness poll loop (immediate probe, poll pacing, slow probe, stop/exit/timeout paths - 40 tests in the file); `tests/integration/opencode/opencode-ownership-runtime.test.ts` exercises real-binary liveness through `waitForPort` (3 runtime cases; positive probes bounded/retried, post-kill negative single-shot).
- Evidence from this pass: the ownership suite's one-shot 1 s positive probe raced real OpenCode latency under load (`83403b3`), and the slow-probe test bound was too tight for runner jitter (`c53b7c7`).
- Actual remaining gaps: (a) no unit-level pin that the managed-restart runner uses the roomy stub context (`efb38cf` is guarded only by the e2e itself); (b) the recovery stub cannot answer OpenCode's checkpoint-update summary prompt; (c) `waitFor`'s fetches have no abort signal, so a hung request is not cut off by the deadline; (d) the left-cluster overlap half of the title-bar fix has no assertion (the appearance spec asserts document overflow only); (e) the real-binary readiness-failure path has no dedicated case beyond the hermetic 500 surfaces.
- Focused correction (proposed): add the missing unit pin for the recovery runner wiring, an explicit timing contract for negative liveness probes, abort signals in `waitFor`, a bounding-box assertion for the left chrome cluster, and one real-binary readiness-failure case. Do not add one-shot wall-clock bounds that a loaded runner can fail.

## 5) R0 exit / gate status

- Baseline classified: yes (failures encountered on the way to green were classified as harness artifact, test timing fragility, test-probe race, and real layout bug; fixes landed).
- Mandatory CI gates on current HEAD: **green** (run 50854765879).
- R0 evidence recorded: this document.
- R2+ product-behavior slices remain blocked only by plan approval/R1a sequencing as defined in the v2 plan (not by red gates).
- R1a: may be prepared; requires owner approval after R0 review (per decision: "GO for R0. R1a requires approval after R0 review").

## 6) Evidence not reproduced locally

- I did not re-run the full local `bun run verify` / full e2e matrix on this HEAD after the green CI run (CI ran it). Per-fix local verification was run as recorded above.
- The R0 screenshots and runtime numbers come from one isolated E2E fixture run (headless Chromium, stub provider); they are a baseline, not a statistical benchmark. Idle CPU and live-model timings remain unmeasured (see §3).
