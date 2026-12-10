# TBAi — Recursive Workspace Test Strategy

**Status:** Future test obligations supporting `CONTEXTUAL_WORKSPACE_IMPLEMENTATION_PLAN.md`. Documentation only; no test in this document has been written or run. No implementation authorized.

**Audited branch / HEAD:** `ui-foundation-upgrade`. **Source-audit baseline:** `4c0cda7` (the commit whose source was inspected). **Documentation revision:** `ce1103d` (the commit that first recorded this recursive model). This correction pass is uncommitted and will be reviewed before any commit.

**Date:** 2026-11-28

**P0 gate:** the first phase proves arbitrary-depth recursion on the installed Dockview 8.9.1 package. The current two-group E2E case is explicitly **not** proof of depth. A specific three-or-more-level case must be written and executed before any content type is added.

**Evidence rule:** a test file's existence is not proof it passed. All current pass counts are agent-reported (`WORKSPACE_PRODUCT_PLAN_AND_ROADMAP.md:187-188,644`); no hosted CI evidence exists. Every future test below must be executed and its exact counts recorded before its phase is accepted.

**Evidence classes used in this document:**

| Class | Meaning |
|---|---|
| **Source-verified** | Read from production source at `4c0cda7`; file:line cited. |
| **Library-verified** | Read from installed Dockview 8.9.1 declarations or official docs. |
| **Prototype-verified** | Read from `prototype/index.html` implementation. |
| **Exploration-verified** | Executed in-session against `recursive-workspace-exploration.html` (UX mockup only, not production). |
| **Test-covered (not run)** | A test source asserts the behavior; read, **not executed** in this task. |
| **Executed** | A command actually run in this task with a recorded exit code. |
| **Future obligation** | Not written or run; must be executed before its phase is accepted. |

---

## 1. Testing principles

1. **Behavior, not layout.** Assert the dependency or invariant, not formatting or DOM wrapping. Source-text guards must assert an invariant and be able to fail.
2. **Prove the guard can fail.** For each new guard: introduce the defect, run the test, watch it fail, revert, run it green. Record the mutation and result.
3. **Layer appropriateness.** Pure logic → unit; component contracts and state isolation → DOM (happy-dom); real Dockview geometry, DnD, streams, and persistence → Playwright E2E; server contracts and containment → integration.
4. **No weakening.** Never delete a test to make a gate green; never relax TypeScript, lint, or assertions.
5. **All tests under `tests/`** (`bun run test:locations` is a hard gate). Layer first, feature second.
6. **Exact reporting.** Record command, exit code, pass/fail/skip counts, and what was skipped.
7. **Preserve chat invariants.** Every widening of panel identity must leave the existing chat-only assertions behaviorally identical: `parseTabKey`, the claim-by-tab-key registry, `renderer:"always"`, and move≠close.

---

## 2. Test layers and what each must cover

### 2.0 P0 — recursive foundation (must pass before P1)

| Case | User-visible behavior | Assertion |
|---|---|---|
| Split right | One pane becomes two side by side | 2 groups, distinct group ids, both panels present |
| Split child down | The child pane becomes two stacked | 3 groups; the original child is now a branch with two leaves |
| Split descendant right | A grandchild pane splits again | 4 groups; **three or more levels** in `grid.root` |
| Save / reload / restore | Deep arrangement returns exactly | every panel id, size, active tab and group structure preserved |
| Move between panes | Drag a panel to another group | no `onPanelClose`, no disposal, identity preserved |
| Focus navigation | Move focus across nested groups | active panel follows; keyboard/ARIA baseline present |
| Minimum sizes | Drag sash beyond limit | pane clamps to minimum; no zero-size pane |
| **Create empty child pane** | Split right/down with no content type | `api.addGroup({ position: { referenceGroup, direction } })` creates a group with zero panels; parent branch gains a leaf |
| **Cancel content selection** | Cancel the chooser on the empty pane | `api.removeGroup(emptyGroup)` removes it; no orphan empty leaf in `toJSON()` (an empty group that never held a panel is NOT auto-removed by `closeEmptyGroups: true`) |
| **Fill empty pane** | Choose a content type after creating the empty pane | `api.addPanel({ position: { referenceGroup: emptyGroup, direction: 'within' } })` fills it; group now holds one panel |
| **Close last tab** | Close the only tab in a pane | group removed (`closeEmptyGroups` default `true`); sibling groups untouched |
| **Move last tab out** | Drag the only tab to another group | source group removed; target group gains the tab; no close event |
| **Reuse / recreate pane** | Open content after a pane was removed | deterministic target per architecture §7.7; new pane created only when no group remains |
| **Save / reload with empty workspace** | Close every tab, reload | safe empty layout; next open creates a fresh root pane |
| **All tabs closed** | Workspace has zero panels | watermark/empty state; no crash; no orphaned group in `toJSON()` |
| **Configuration** | Harness options | `closeEmptyGroups: true`, `noPanelsOverlay: 'watermark'`; source guard asserts `noPanelsOverlay: 'emptyGroup'` is not used (it retains only the final group, not ordinary groups — architecture §7.5) |

**Evidence rule:** this case must be executed against the real installed package. Do not claim it passes from source inspection, from the existing two-group E2E case, or from the UX exploration. The three mechanisms — `closeEmptyGroups`, `noPanelsOverlay`, `api.addGroup()` — are verified separately (architecture §7.5).

### 2.1 Unit — `tests/unit/web/workspace/`

| Area | Future cases | Must fail if |
|---|---|---|
| `contentTypeForPanelId` | `chat:`/`agent:` delegate to existing classifier; reserved non-chat prefixes map to their types; unknown prefix → `null` | `parseTabKey` widened, or a non-chat prefix collides with `chat`/`agent` |
| `parsePanelParams` — **chat branch** | Existing cases at `dockview-params.test.ts:36-42,50-59,73-86` remain byte-identical: exact key set `{contentType,tabKey}`, JSON-safe, `contentTypeForTabKey(tabKey) === contentType` | Cross-check removed, extra field allowed, or non-serializable value admitted |
| `parsePanelParams` — **tool branch** | Separate cases: exact key set `{kind,panelId,contentType}`; `panelId` matches `<type>:<uuid>`; `contentType` in the tool enum; a chat-shaped object is **rejected** by the tool parser and vice versa | Either branch accepts the other's shape, or `tabKey` is forced onto tool panels |
| `desiredPanelIds` | Keeps canonical chat keys + non-chat ids, dedupes; `desiredPanelKeys` still drops malformed keys (`panel-registry.test.ts:32-38`) | `desiredPanelKeys` relaxed or claim Set keyed by panel id |
| `reconcileLayout` (widened) | Non-chat panel kept when id in `allowedPanelIds`; stale chat refs still dropped (`layout-persistence.test.ts:89-102`); floating/popout/edge still dropped (`:144-162`) | Allowed set auto-accepts all ids, or the chat `params.tabKey === id` invariant removed |
| Controller | Adds non-chat panel with `renderer:"always"`; `focusOrOpen` accepts known non-chat id; `onPanelClose` never called for non-chat id; `onPanelRemoved` called | `parseTabKey` guard used for non-chat, or close semantics leak to non-chat |
| Opening service | Request → identity key → reuse/create; duplicate detection by identity not title; modifier override forces new; placement options passed | Identity keyed by title, or placement omitted |
| Panel state module | Per-panel state keyed by panel id; corrupt payload falls back field-by-field; no secrets/paths stored | State keyed by type only, or corrupt read throws |
| **Context resolution** | Each tab resolves its own context; automatic open inherits from the source tab's context; manual add with no source uses the deterministic rule; a sibling tab's context change does not mutate another tab | Context stored on the group/pane instead of the tab, or inherited from unrelated active conversation |

### 2.2 DOM — `tests/dom/workspace/`

| Area | Future cases | Must fail if |
|---|---|---|
| Multi-panel identity | Two chat panels with different conversations get distinct runtimes; same conversation refused (`direct-host-parity.test.tsx:274-281` extended) | Claim removed or keyed by panel id |
| **Chat identity contract** | Chat panel survives save/load with exact `data-param-keys="contentType,tabKey"` and `contentTypeForTabKey(tabKey) === contentType` (`dockview-split-group-contract.test.tsx:149-153,180`) | Chat params widened with a state field or cross-check removed |
| **Tool identity contract** | Tool panel survives save/load with exact `data-param-keys="kind,panelId,contentType"`; no `tabKey` attribute present; a chat-shaped panel is not accepted as a tool panel | Tool params carry `tabKey`, or the two contracts are merged into one loose shape |
| Per-panel state isolation | File Viewer A and B hold different current files/scroll; focusing one does not change the other | State keyed by type or shared module singleton |
| Focus non-destructive | Focusing panel B leaves panel A's host, composer, and activation generation unchanged | `focusOrOpen` removes or replaces a panel |
| Tab ownership | No second conversation-tab store; global strip retired; group-scoped active-panel change updates only that group | Two strips render conversation tabs |
| Automatic click handlers | Clicking a file path in a tool card calls the opening service with correct identity; clicking a URL does the same | Handler missing or wrong type inferred |
| **Context per tab** | Two tabs in one group carry different project contexts; header/state reflects each tab's own context; switching active tab does not rewrite the other's context | Context read from group or global active conversation |
| **Empty-group lifecycle** | Closing the last tab removes the group; closing a non-last tab keeps it; a sibling group is never removed by another group's close | `closeEmptyGroups` handling removed, or close cascades to siblings |
| Source guards | Generic infra imports no OpenCode internals (`OpenCodePanel.integration.test.tsx:575-609`); `chatTabs.ts` unchanged; no second layout engine import | New panel component placed in generic infra |

### 2.3 Integration — `tests/integration/`

| Area | Future cases | Must fail if |
|---|---|---|
| File list/read API | Conversation-scoped root resolution; traversal `../` rejected; symlink escape rejected; missing folder → `folder_unavailable`; missing conversation → `conversation_missing`; bounded reads; no absolute path returned as authority | `resolveSafe` bypassed or client-supplied root accepted |
| Zod validation | Bounded strings; `conversationId` min 1/max 200; `safeParse` failure → 400 with issues; server re-resolves root after validation | Schema loosened or root taken from body |
| Browser (if approved) | Origin isolation; no access to app credentials/API; teardown on panel close | Embedded surface shares app origin |
| Terminal (if approved) | cwd confinement; process teardown with panel; no auto-approve; explicit unsandboxed warning | Process outlives panel or shell described as sandboxed |

### 2.4 E2E — `tests/e2e/workspace/`

| Case | User-visible flow | Assertion |
|---|---|---|
| Manual open beside | Click `+` → choose File Viewer → Beside | Both panels visible; chat runtime/composer/scroll intact |
| Manual open below | Click `+` → choose Terminal → Below | Vertical split; sash resizes; both visible |
| Click file | Click `src/services/workspace.ts` in chat | File Viewer opens/activates with tree context; conversation tab untouched |
| Click URL | Click docs link in chat | Browser panel opens/activates with that URL |
| Duplicate click | Click same file twice | One panel focused, not duplicated; modifier creates second |
| Two chats | Click second conversation in Chat Threads | Two chat panels, distinct identities, independent runtimes |
| Move | Drag File Viewer tab below chat | `onDidMovePanel` + settled mutation; no close; state survives |
| Close one panel | Close File Viewer | Only that panel removed; conversation membership/history untouched |
| **Close last tab in a pane** | Close the only tab of a pane | That group removed; all sibling groups and their panels intact |
| **Move last tab out** | Drag the only tab into another pane | Source group removed; target gains tab; no close event |
| **Open after pane removal** | Close a pane, then open content | Target chosen per architecture §7.7; no invisible pane |
| **Create empty pane then cancel** | Split with no content, cancel chooser | Empty pane removed explicitly; no orphan leaf in `toJSON()` |
| **All tabs closed** | Close every tab, reload, open again | Empty workspace safe; next open creates a fresh root pane |
| **Context inheritance** | Click a file from a Project B chat | Viewer context is Project B, not the active Project A conversation |
| **Two projects, one group** | Put Project A and Project B tabs in one group | Each tab keeps its own context; switching tabs does not cross-contaminate |
| Restart | Reload with mixed layout | All panel types restored; chat rebinds; viewer rebinds to conversation + relative path; browser reopens URL |
| Corrupt layout | Inject invalid JSON | Safe default; no crash |
| Stale conversation | Delete a conversation, reload | Its panel pruned; other panels intact |
| Unavailable folder | Remove project folder, open Files | Clear unavailable state; folder row preserved |
| Narrow window | Resize to minimum | Minimum sizes respected; no panel silently disposed |
| Keyboard/a11y | Tab through panels and tabs | ARIA roles present; focus visible; roving tabindex works |

---

## 3. Guard-failure proofs (required for each new guard)

| Guard | Defect to introduce | Expected failure |
|---|---|---|
| Non-chat id classifier | Map a non-chat prefix through `parseTabKey` | Unit classifier case fails |
| Chat params invariant | Add a state field to the chat branch of `PanelParams` | `dockview-params.test.ts:80-86` and DOM chat `data-param-keys` case fail |
| Tool params invariant | Add `tabKey` to the tool branch | DOM tool `data-param-keys` case fails |
| Reconciliation preservation | Remove non-chat ids from `desiredPanelIds` | Unit reconcile case fails; E2E restart loses panel |
| Chat-host claim | Key claim by panel id instead of tab key | DOM duplicate-claim case fails |
| Reuse by identity | Key by title instead of identity key | Unit duplicate case fails; E2E duplicate-click creates two panels |
| Per-panel state | Share one module-level state object | DOM state-isolation case fails |
| Context per tab | Read context from group/global active conversation | DOM context-per-tab and E2E context-inheritance cases fail |
| Empty-group lifecycle | Disable `closeEmptyGroups` handling or cascade close to siblings | P0 close-last-tab and E2E close cases fail |
| Cancel empty pane | Skip `api.removeGroup` on cancel | P0 cancel-content-selection case fails; orphan empty leaf in `toJSON()` |
| `noPanelsOverlay` misuse | Set `noPanelsOverlay: 'emptyGroup'` | P0 configuration source guard fails; architecture §7.5 contradiction |
| File containment | Skip `resolveSafe` | Integration traversal/symlink cases fail |
| No write path | Add a write call in File Viewer | Source guard fails |
| Browser ADR gate | Implement before ADR | Documentation gate fails review |

Record the mutation, the failing command, and the reverted green run in the phase report.

---

## 4. Acceptance-criteria coverage (DP-01 … DP-18)

Every criterion maps to at least one future test above. No criterion is satisfied by a source-text guard alone. DP-09 and DP-15 may be deferred only by an approved ADR; a deferral is recorded, not silently assumed.

| ID | Criterion | Covering test(s) |
|---|---|---|
| DP-01 | Chat Threads fixed left navigator | DOM shell guard + E2E navigation (P4) |
| DP-02 | Multiple panes with different content visible | DOM multi-panel + E2E (P0/P4) |
| DP-03 | Pane vs content terminology; discriminated identity | Unit chat + tool identity cases (P1) |
| DP-04 | Any pane can split right/down; child can split again | **E2E 3+ level case (P0)** |
| DP-05 | Per-panel state preserved on focus change | DOM state isolation + E2E focus-return (P2/P8) |
| DP-06 | Opening/focusing never removes another pane | E2E multi-pane focus + unit reconcile (P1/P3) |
| DP-07 | File context server-resolved per conversation | Integration containment + source guard (P5) |
| DP-08 | Click file opens/focuses File Viewer beside source | E2E click-file (P3/P5) |
| DP-09 | Click URL opens/focuses Browser | E2E click-URL + ADR gate (P3/P6) |
| DP-10 | Reuse by identity; modifier forces new | Unit + E2E duplicate cases (P3) |
| DP-11 | One conversation-tab owner | Source guard + DOM (P4) |
| DP-12 | Deep layout saves/restores with identities, sizes, active tabs | Unit + E2E deep restart (P0/P2) |
| DP-13 | Direct/OpenCode isolated; no second engine/runtime | Source guards + DOM mixed-host (P1/P4) |
| DP-14 | Stale/deleted/unavailable fail safely | Unit + E2E (P2/P8) |
| DP-15 | File/Browser/Terminal security enforced | Integration security + ADR gates (P5/P6/P7) |
| DP-16 | Keyboard, focus, a11y, min sizes, narrow window, performance | DOM a11y + E2E narrow + measurements (P8) |
| **DP-17** | Move panel between panes without close semantics | E2E move + unit (P0/P1) |
| **DP-18** | Empty-pane lifecycle after last tab closes | P0 close-last-tab / move-last-out / all-tabs-closed + E2E (P0/P8) |

---

## 5. Quality gates for each phase

- `bun run typecheck` (four projects) exit 0.
- `bun run lint` (`--error-on-warnings`) exit 0.
- `bun run format:check` exit 0.
- `bun run test:locations` exit 0.
- `bun run build` exit 0.
- `bun run verify` exit 0 with exact counts recorded.
- `bun run test:e2e --project=chromium-headless dockview-workspace.spec.ts` exit 0 with exact counts recorded.
- `bun run security` where the phase touches file/browser/terminal surfaces.

Compilation or a passing count is not completion; the full diff must be reviewed and unrelated work preserved.

---

## 6. What was actually executed in this correction pass

| Command / action | Result | Class |
|---|---|---|
| `git status --short`, `git rev-parse HEAD`, `git ls-remote origin` | clean tree except pre-existing untracked screenshots; HEAD `ce1103d` matches remote | Executed |
| Grep of installed `dockview-core@8.9.1` declarations for `closeEmptyGroups` | `options.d.ts:400-405` — defaults to `true`; `main.esm.mjs:17596-17597` confirms | Library-verified |
| Browser-driven interaction run against `recursive-workspace-exploration.html` | 3+ level splits reached depth 5; six content types visible; file/URL click, reuse, save/restore, tab move, close-last-tab all behaved as specified | Exploration-verified (UX mockup only) |

No unit, DOM, integration, or E2E test was executed. No production test pass is claimed.
