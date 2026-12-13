/**
 * Lazy-split proof entry (spike only).
 *
 * Imports the GenUI renderer stack only on demand, the way the Phase 2 fence
 * wrapper will. Built by the Phase 0 evidence command:
 *
 *   cd web
 *   bun build ../tests/genui-spike/lazy-entry.tsx --target=browser --outdir ../tests/.artifacts/genui-spike
 *
 * The assertion is on the OUTPUT: the entry chunk must not contain the GenUI
 * renderer, and a separate async chunk must.
 */

const load = (): Promise<string> =>
  Promise.all([import("@json-render/react"), import("@json-render/shadcn")]).then(
    ([reactPackage, shadcnPackage]) =>
      `react:${Object.keys(reactPackage).length} shadcn:${Object.keys(shadcnPackage).length}`,
  );

const button = document.createElement("button");
button.type = "button";
button.textContent = "load genui";
button.addEventListener("click", () => {
  void load().then((summary) => {
    document.body.dataset.genui = summary;
  });
});
document.body.append(button);
