---
name: genui
description: Use when a reply should contain an interactive generated interface (a form, dashboard, filters, metric cards, charts). Emits a spec fence of JSONL patches that the chat renders with json-render. Not needed for ordinary prose or plain code.
---

# GenUI

The chat renders generated interfaces from a dedicated Markdown fence. When a
UI materially improves the answer:

1. Write the conversational introduction as normal text first.
2. Open ONE fenced code block tagged `spec` (canonical) or `ui-spec`.
3. Inside it, emit RFC 6902 JSONL patch lines that build the tree
   progressively: `/root`, then `/elements/<key>` entries, then `/state/*`
   for form defaults.
4. Use only catalogued components and exact prop names. The complete
   vocabulary, prop names and generation rules are bundled beside this skill at
   `references/catalog.md` - read it instead of guessing (it is generated from
   the same catalog the renderer uses). Cheat sheet for the components models
   most often guess wrong:

   - Charts: `BarChart`, `LineChart`, `AreaChart`, `PieChart` with
     `{ data: [{ label, value }], series?, height? }` — never invent `Chart`
     or `Rechart`.
   - Custom components: `Metric` (`label, value, delta?, trend?, caption?`),
     `ChoiceCard` (`title, description?, options, multiple?, allowNote?,
     value?, note?`), `CodeSnippet` (`code, language?, title?`).
   - App actions (on `Button.on.press` only): `submitResponse`,
     `copyToClipboard`, `openUrl`, `showToast`, `downloadFile`.
   - Directives for prop values: `$format`, `$math`, `$concat`, `$count`,
     `$truncate`, `$pluralize`, `$join` (full reference in
     `references/catalog.md`).
5. Keep prose outside the fence; never put explanations inside the patch
   block.
6. Finish the fence before the end of the response.

UI is optional: answer in text when a generated interface adds nothing. Never
claim ordinary `json`/`jsonl` fences - they must keep rendering as code.
