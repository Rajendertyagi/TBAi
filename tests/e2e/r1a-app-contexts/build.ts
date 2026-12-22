/**
 * Bundle the R1a real-host harness with Bun.build.
 *
 * Two Bun-vs-Vite gaps are bridged here, both build-only:
 *  - the web app uses Vite's `?raw` suffix for two spellcheck dictionaries;
 *    a small plugin resolves those imports to their file text;
 *  - React must be a SINGLE instance: the entry lives outside `web/`, so every
 *    bare `react` / `react-dom*` import (entry and web/src alike) is redirected
 *    to `web/node_modules`.
 * Everything else is the real application code.
 */
import fs from "node:fs";
import path from "node:path";

const DIR = import.meta.dir;
const REPO = path.resolve(DIR, "..", "..", "..");
const WEB_MODULES = path.join(REPO, "web", "node_modules");
const OUT = path.resolve(DIR, "..", "..", ".artifacts", "r1a-app-contexts");

fs.mkdirSync(OUT, { recursive: true });

const reactRedirects: Array<[RegExp, string]> = [
  [/^react$/, path.join(WEB_MODULES, "react", "index.js")],
  [/^react\/jsx-runtime$/, path.join(WEB_MODULES, "react", "jsx-runtime.js")],
  [/^react\/jsx-dev-runtime$/, path.join(WEB_MODULES, "react", "jsx-dev-runtime.js")],
  [/^react-dom$/, path.join(WEB_MODULES, "react-dom", "index.js")],
  [/^react-dom\/client$/, path.join(WEB_MODULES, "react-dom", "client.js")],
];

const result = await Bun.build({
  entrypoints: [path.join(DIR, "entry.tsx")],
  target: "browser",
  outdir: OUT,
  minify: true,
  splitting: true,
  // Vite injects import.meta.env; Bun does not. The app reads DEV/PROD/MODE.
  define: {
    "import.meta.env.DEV": "false",
    "import.meta.env.PROD": "true",
    "import.meta.env.MODE": JSON.stringify("production"),
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  plugins: [
    {
      name: "web-app-shims",
      setup(build) {
        build.onResolve({ filter: /\?raw$/ }, async (args) => {
          const resolved = await Bun.resolve(args.path.slice(0, -"?raw".length), args.resolveDir);
          return { path: resolved, namespace: "raw" };
        });
        build.onLoad({ filter: /.*/, namespace: "raw" }, async (args) => {
          const text = await Bun.file(args.path).text();
          return { contents: `export default ${JSON.stringify(text)};`, loader: "js" };
        });
        for (const [filter, target] of reactRedirects) {
          build.onResolve({ filter }, () => ({ path: target }));
        }
      },
    },
  ],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
console.log(`[r1a-app-contexts] bundled to ${OUT}`);
