---
name: genui
description: Use when a reply should contain an interactive generated interface (a form, dashboard, filters, metric cards). Emits a spec fence of JSONL patches that the chat renders with json-render. Not needed for ordinary prose or plain code.
---

# GenUI

The chat renders generated interfaces from a dedicated Markdown fence. When a
UI materially improves the answer:

1. Write the conversational introduction as normal text first.
2. Open ONE fenced code block tagged `spec` (canonical) or `ui-spec`.
3. Inside it, emit RFC 6902 JSONL patch lines that build the tree
   progressively: `/root`, then `/elements/<key>` entries, then `/state/*`
   for form defaults.
4. Use only catalogued components and exact prop names. The vocabulary is the
   shared catalog in `src/shared/genui/catalog.ts` (36 standard shadcn
   components); the full generated guidance is `GENUI_INSTRUCTIONS` in
   `src/shared/genui/prompt.ts` - read it instead of guessing.
5. Keep prose outside the fence; never put explanations inside the patch
   block.
6. Finish the fence before the end of the response.

UI is optional: answer in text when a generated interface adds nothing. Never
claim ordinary `json`/`jsonl` fences - they must keep rendering as code.
