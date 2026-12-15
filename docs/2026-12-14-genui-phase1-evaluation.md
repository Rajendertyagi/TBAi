# GenUI Phase 1 - real-model evaluation (2026-12-14)

Setup: 10 representative prompts sent through TBAi's own `/api/chat` to
`agnes-3.0-flash` (the configured provider), each prefixed with the real
`GENUI_INSTRUCTIONS`. Replies were scored by the REAL parser
(`createSpecParser` with the production caps and known types). One run per
prompt (this is a first pass, not the final multi-run decision). Raw replies are
retained under `D:\Coding\OpenCode\user\tmp\opencode\genui-eval\`.

## Results - full 36-component prompt (25,528 chars)

| # | Prompt | Fence | Status | Elements | Warnings | Unused | Dropped |
|---|---|---|---|---|---|---|---|
| 1 | Sales dashboard | yes | ready | 21 | 0 | 0 | 0 |
| 2 | Laptop comparison | yes | ready | 5 | 0 | 0 | 0 |
| 3 | Tip calculator | yes | ready | 12 | 0 | 0 | 0 |
| 4 | Signup form | yes | ready | 9 | 0 | 0 | 0 |
| 5 | Deployment status | yes | ready | 10 | 0 | 0 | 0 |
| 6 | SaaS pricing | yes | ready | 34 | 0 | 0 | **1** |
| 7 | Weekly summary | yes | ready | 10 | 0 | 0 | 0 |
| 8 | Settings tabs | no | - | - | - | - | empty reply |
| 9 | KPI card | yes | ready | 6 | 0 | 0 | 0 |
| 10 | Water cycle | yes | ready | 13 | 0 | 0 | **3** |

Summary: 9/10 fences, 9/10 ready, 0 unknown-prop warnings, 0 unused elements,
2 outputs with dropped patch lines, 1 empty reply.

## A/B - focused 15-component prompt (21,939 chars, -14%)

Same 10 prompts, same model, the catalog trimmed to the common display and
form components. Result: 9/10 fences; the single failure moved from prompt 8 to
prompt 6. No truncation or warning was observed in the fenced replies.

## Reading (honest)

- **No vocabulary confusion was observed** with either prompt: the model used
  real component and prop names (0 unknown-prop warnings, 0 unused elements).
  The residual failures are FORMAT/runtime ones - an empty reply and JSONL
  lines that split mid-object - not the model inventing components.
- **The A/B is inconclusive at one run per prompt**: the same fence rate with a
  different single failure is consistent with variance, not with a quality win.
  The 14% prompt saving is real; the quality claim is not yet. A decision needs
  at least 3 runs per prompt scored on the recorded rubric (component choice,
  layout readability, prop correctness, no hallucinated types).
- **No `GENUI_CUSTOM_RULES` change is justified by this evidence.** The observed
  failures are not wording failures; tuning them from one run would be guesswork.
  Revisit after the multi-run pass.
- **Not covered**: Charts, Metric, CodeSnippet and ChoiceCard do not exist yet,
  so this evaluation could not test them; the settings-tabs prompt hit the only
  empty reply and should be re-run.

## Follow-up (tracked)

1. Run the evaluation 3x per prompt (both prompt variants) and score the rubric.
2. Re-run prompt 8 specifically.
3. Tune the rules only from failures that repeat across runs.
4. Per-token re-render isolation (plan item 4): covered by the DOM case in
   `tests/dom/genui/genui-streaming-gate.test.tsx` ("streaming a sibling
   message does not remount a settled fence", 2026-12-15) - a settled fence
   in Raw view keeps its DOM node while a sibling streams.
5. Virtualized-overlay E2E (plan item 5): still outstanding. The DOM
   overlay-lifecycle simulation exists, but a Playwright case driving the
   real virtualizer (trigger row scrolled out of the window, overlay opened
   and used) has not been written; it needs a virtualization harness the
   gallery spec does not provide. Recorded here rather than silently dropped.
   **Maintainer decision (2026-12-15): skip for now** - revisit only if
   scroll-back state bugs appear during manual testing; the DOM tests
   already cover remount restoration.
