# GenUI Phase 6 evidence: OpenCode parity (same fence carrier)

Date: 2026-12-13. Branch `ui-foundation-upgrade`, base `c65c39c`.
Plan: `docs/2026-12-13-TBAi-json-render-genui-implementation-plan.md` §10 Phase 6, §4.6.

## Decision: no OpenCode projection - the fence surface is the GenUI path

Studied the installed official client (`@opencode/client@2.5.1`) and the TBAi
projection:

- **No stable native GenUI payload exists.** An OpenCode v2 assistant message's
  content union is `text | reasoning | tool` (`dist/promise/generated/types.d.ts`:
  `SessionMessageAssistantText` at :956, `SessionMessageAssistantReasoning` at
  :961, `SessionMessageAssistantTool` at :4147). There is no data part, custom
  part, or extension field that could carry a generated-UI spec. The event
  stream is the same vocabulary (`session.text.*`, reasoning, tool, status).
- **A spec fence is ordinary text.** TBAi's projection maps a text part verbatim
  to an assistant-ui text part (`web/src/features/opencode/v2MessageProjection.ts:177-180`),
  which renders through the shared `MarkdownText` -> Streamdown ->
  `STREAMDOWN_RENDERERS` surface - the same registry Direct chat uses.

So projecting a "GenUI payload" would mean inventing a wire contract from
arbitrary assistant text, which the plan forbids. **No OpenCode change was
made**; the `spec` / `ui-spec` fence is the supported GenUI path in Code mode,
exactly as in Direct chat. Permissions, questions, cancellation, session
ownership and runtime isolation are untouched because nothing in
`web/src/features/opencode` changed.

## Verification

`tests/dom/opencode/genui-fence-projection.test.tsx` (2 pass):

1. the REAL projection keeps the fence verbatim (text contains the fence and
   `/elements/main`);
2. the projected message renders as generated UI through the real
   `MarkdownText` (surface present, Card title and body text on screen).

Runtime isolation: `git status` shows no change under `web/src/features/opencode`;
the existing OpenCode DOM suites run in the same `test:dom` pass.

## Open items

- The `submitResponse` bridge in Code mode would append a normal user message to
  the OpenCode thread (the same established append flow, no tool execution); it
  is not exercised end-to-end in Code mode here.
- Full OpenCode event-fixture coverage of a streaming spec fence (as opposed to
  a settled projected message) remains future work; the carrier is identical to
  Direct's, which is covered.

## Isolating the code-mode streaming gate (2026-12-14)

Layer 1 - plain MarkdownText (no projection), a RUNNING message whose text is an
incomplete spec fence (root + one Card element, no closing fence):
`tests/dom/genui/genui-streaming-gate.test.tsx`, **1 pass**, classified marker
= **genui-surface**. The fence renderer IS invoked for an incomplete fence on
the plain path; there is no incompleteness gate at this layer.

Conclusion: the intermediate states that rendered NOTHING in the OpenCode
projection attempts are dropped at/above the projection layer (or by the
test's running-status override), not by the fence renderer. The exact
projection-side cause was not isolated in this job, and no gating change was
made.

## Projection vs direct streaming fence (2026-12-14)

`tests/dom/opencode/genui-fence-projection.test.tsx` now renders the SAME
unclosed spec fence (root + one Card, no closing fence) two ways through the
same real MarkdownText scene:
- layer 1 control (hand-built settled message): **genui-surface**;
- layer 2 (the real v2 projection of that text): **genui-surface**.

Conclusion: for a SETTLED message the projection does not drop or mangle the
unclosed fence - both layers reach the GenUI surface. The empty mid-stream
renders observed earlier therefore come from the RUNNING path (the running
status override in the harness, or running-status handling), not from the
projection's text mapping. The running path itself was not isolated further.
No gating was changed.

## Correction (2026-12-14): the classifications are asserted, and the running path renders

The earlier section logged the projection classification without asserting
it. Now pinned in `tests/dom/opencode/genui-fence-projection.test.tsx`
(3 pass): the same unclosed fence classifies as `genui-surface` in all
three mounts - hand-built settled control, real v2 projection (settled), and
real v2 projection of a RUNNING message (message + text part status
running).

Conclusion: there is no mid-stream projection gap in what reaches
MarkdownText. The empty renders seen in the earlier attempts came from the
old harness, not from the projection or the running status. No gating was
changed.
