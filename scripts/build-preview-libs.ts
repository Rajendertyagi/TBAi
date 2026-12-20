/**
 * Pre-build the browser ESM modules the artifact sandbox imports offline.
 *
 * ## What this produces
 *
 * `dist/web/preview-libs/` (inside the served SPA directory, so the packaged
 * app carries it) containing, from ONE `Bun.build`:
 *
 * - one browser ESM entry per pinned import-map specifier;
 * - the shared chunks splitting produced (React lives in exactly one of them);
 * - a copy of `@tailwindcss/browser`'s global IIFE when that package is
 *   installed;
 * - `manifest.json`, the allowlist the static route serves from, mapping each
 *   specifier to its content-hashed file name.
 *
 * ## Pinned build options
 *
 * `target: "browser"`, `format: "esm"`, `splitting: true` and
 * `naming: "[name]-[hash].[ext]"`. Splitting is what makes the shared React
 * chunk exist instead of React being duplicated into every entry - a duplicate
 * would surface in the artifact as "Invalid Hook Call". The build therefore
 * refuses to finish if React is defined in more than one emitted file, or if a
 * React-consuming entry cannot reach the one chunk that defines it. Both checks
 * scan EVERY emitted file, not only the named entries.
 *
 * ## Entry shape
 *
 * A CJS-backed package (React and its subpaths) cannot be re-exported with
 * `export *`: Bun's CJS interop puts the module behind a runtime namespace
 * object, which a wildcard cannot be statically analysed through, so the entry
 * would expose only `default`. Those entries therefore declare each public
 * name explicitly (`import * as mod from "react"; export const useState =
 * mod.useState;`). Genuinely ESM packages keep `export *`, which Bun does
 * analyse into named exports.
 *
 * ## Where entries are written
 *
 * Bun resolves bare specifiers relative to the entry file, so the temporary
 * entry files live under `web/node_modules/.cache/`: from there resolution
 * walks up to `web/node_modules` (lucide-react, recharts, clsx, tailwind-merge)
 * and then to the hoisted root `node_modules` (react, react-dom). They are
 * removed in a `finally` block.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PREVIEW_LIBS_DIR,
  PREVIEW_LIBS_MANIFEST_NAME,
  type PreviewLibsManifest,
} from "../src/config/preview-libs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB_ROOT = path.join(REPO_ROOT, "web");

/** One import-map module and how its entry file must re-export it. */
export interface PreviewLibModule {
  /** Bare specifier the import map exposes. */
  readonly specifier: string;
  /** Entry file stem, also the output name prefix. */
  readonly name: string;
  /**
   * Named exports the entry declares explicitly, for a CJS-backed package
   * whose namespace object `export *` cannot be statically analysed through.
   * `null` keeps the wildcard re-export for a genuine ESM package. Never
   * contains `default`; that one is governed by `withDefault`.
   */
  readonly namedExports: readonly string[] | null;
  /**
   * Re-export the default export too. For a CJS package it is the interop
   * default (the module object); for an ESM package it is the package's own
   * default, which `export *` never carries.
   */
  readonly withDefault: boolean;
}

/**
 * The React surface artifacts actually import: hooks, elements, contexts,
 * refs, children helpers and the component primitives. Curated rather than
 * copied wholesale so the import map promises a reviewed API.
 */
const REACT_NAMED_EXPORTS = [
  "Component",
  "Fragment",
  "StrictMode",
  "Suspense",
  "createElement",
  "cloneElement",
  "isValidElement",
  "createContext",
  "useContext",
  "useState",
  "useEffect",
  "useLayoutEffect",
  "useMemo",
  "useCallback",
  "useRef",
  "useReducer",
  "useId",
  "useTransition",
  "startTransition",
  "memo",
  "forwardRef",
  "lazy",
  "Children",
  "createRef",
] as const;

/** The exact import-map module set. Adding one here adds it to the manifest. */
export const PREVIEW_LIB_MODULES: readonly PreviewLibModule[] = [
  { specifier: "react", name: "react", namedExports: REACT_NAMED_EXPORTS, withDefault: true },
  {
    specifier: "react-dom",
    name: "react-dom",
    namedExports: ["createPortal", "flushSync"],
    withDefault: false,
  },
  {
    specifier: "react-dom/client",
    name: "react-dom-client",
    namedExports: ["createRoot", "hydrateRoot"],
    withDefault: false,
  },
  {
    specifier: "react/jsx-runtime",
    name: "react-jsx-runtime",
    namedExports: ["jsx", "jsxs", "Fragment"],
    withDefault: false,
  },
  {
    specifier: "react/jsx-dev-runtime",
    name: "react-jsx-dev-runtime",
    namedExports: ["jsxDEV", "Fragment"],
    withDefault: false,
  },
  { specifier: "lucide-react", name: "lucide-react", namedExports: null, withDefault: false },
  { specifier: "recharts", name: "recharts", namedExports: null, withDefault: false },
  { specifier: "clsx", name: "clsx", namedExports: null, withDefault: true },
  { specifier: "tailwind-merge", name: "tailwind-merge", namedExports: null, withDefault: false },
];

/** The Tailwind v4 browser runtime, copied (not bundled) as a global IIFE. */
export const PREVIEW_TAILWIND_SPECIFIER = "@tailwindcss/browser";

/** Output name stem for the copied Tailwind runtime. */
export const PREVIEW_TAILWIND_OUTPUT_STEM = "tailwindcss-browser";

/**
 * Marks a React implementation's shared-internals object. It is created once
 * per React copy in both the development and production builds, so a second
 * copy - the one that causes Invalid Hook Call - means a second match.
 */
export const REACT_DEFINITION_MARKER = /ReactSharedInternals\s*=\s*\{/g;

/**
 * Marks code that reads or carries React internals. Used only to distinguish a
 * standalone module (no React at all) from an entry that references React
 * without importing the shared chunk.
 */
export const REACT_USAGE_MARKER =
  /ReactSharedInternals|__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE/;

/** Specifiers that do not consume React; every other module must reach its chunk. */
const NON_REACT_SPECIFIERS = new Set(["clsx", "tailwind-merge"]);

/** Test-only input overrides; production calls use the repository defaults. */
export interface BuildPreviewLibsOptions {
  /** Web workspace that owns the package dependencies; defaults to `<repo>/web`. */
  readonly webRoot?: string;
  /** Output directory; defaults to the configured `dist/web/preview-libs`. */
  readonly outDir?: string;
  /** Progress output; defaults to stderr. */
  readonly log?: (message: string) => void;
  /**
   * Tailwind global IIFE to copy. `undefined` auto-resolves the installed
   * package, `null` skips the copy, a path copies that file. Exists because the
   * package is preview-only and may legitimately not be installed.
   */
  readonly tailwindBrowserEntry?: string | null;
}

/** What a successful build produced. */
export interface PreviewLibsBuildResult {
  readonly manifestPath: string;
  readonly manifest: PreviewLibsManifest;
  /** File that defines React - the one shared chunk. */
  readonly reactDefinitionFile: string;
}

/**
 * Copy the exact file names a bundle imports with relative specifiers.
 *
 * @param source - One emitted ESM file.
 * @returns Relative import targets, normalized to file names.
 */
export function relativeImportTargets(source: string): string[] {
  const targets = new Set<string>();
  const pattern = /(?:from\s*|import\s*\(?\s*)["'](\.\/[^"']+)["']/g;
  for (const match of source.matchAll(pattern)) {
    const target = match[1];
    if (target) targets.add(path.posix.normalize(target));
  }
  return [...targets];
}

/**
 * Every file reachable from one emitted file by relative imports, including it.
 *
 * @param startFile - Entry file name.
 * @param sources - Emitted file name to source text.
 * @returns The transitive import closure.
 */
export function importClosure(
  startFile: string,
  sources: ReadonlyMap<string, string>,
): Set<string> {
  const seen = new Set<string>();
  const queue = [startFile];
  while (queue.length > 0) {
    const current = queue.pop();
    if (current === undefined || seen.has(current)) continue;
    seen.add(current);
    const source = sources.get(current);
    if (source === undefined) continue;
    for (const target of relativeImportTargets(source)) {
      if (!seen.has(target)) queue.push(target);
    }
  }
  return seen;
}

/**
 * Statically collect the export names of one emitted ESM entry.
 *
 * A text scan, not a parser: it reads the forms Bun emits - an export list
 * (`export { a, b as c }`), direct declarations (`export const x = ...`) and
 * `export default` - plus whether a wildcard re-export remains. That is enough
 * to assert the manifest's public surface without executing the bundle.
 *
 * @param source - One emitted entry file.
 * @returns The exported names, and whether `export * from` is still present.
 */
export function scanExportedNames(source: string): {
  names: Set<string>;
  hasWildcard: boolean;
} {
  const names = new Set<string>();
  for (const match of source.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const item of (match[1] ?? "").split(",")) {
      const parts = item
        .trim()
        .split(/\s+as\s+/)
        .map((part) => part.trim());
      const name = parts[parts.length - 1];
      if (name) names.add(name);
    }
  }
  for (const match of source.matchAll(
    /export\s+(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g,
  )) {
    if (match[1]) names.add(match[1]);
  }
  if (/export\s+default\b/.test(source)) names.add("default");
  return { names, hasWildcard: /export\s*\*\s*from\b/.test(source) };
}

/**
 * Count React implementations across EVERY emitted file.
 *
 * @param sources - Emitted file name to source text.
 * @returns File name to marker count, for files that contain at least one.
 */
export function countReactDefinitions(sources: ReadonlyMap<string, string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [name, source] of sources) {
    const count = source.match(REACT_DEFINITION_MARKER)?.length ?? 0;
    if (count > 0) counts.set(name, count);
  }
  return counts;
}

/**
 * Assert that exactly one emitted file defines React.
 *
 * @param sources - Emitted file name to source text.
 * @returns The file that defines React.
 * @throws When React is defined zero times or more than once.
 */
export function assertSingleReactInstance(sources: ReadonlyMap<string, string>): string {
  const counts = countReactDefinitions(sources);
  const occurrences = [...counts.values()].reduce((total, count) => total + count, 0);
  const [reactFile] = counts.keys();
  if (occurrences !== 1 || reactFile === undefined) {
    throw new Error(
      `expected exactly one React implementation across ${sources.size} preview-lib files, ` +
        `found ${occurrences}: ${[...counts].map(([name, count]) => `${name} (${count})`).join(", ")}`,
    );
  }
  return reactFile;
}

/**
 * Assert every import-map entry that touches React reaches the one React chunk.
 *
 * An entry passes when the React-defining file is in its import closure. An
 * entry that does not import React at all also passes - React 19's production
 * `jsx-runtime` is a standalone element factory with no hooks dispatcher, so
 * demanding a React import from it would assert something false. What fails is
 * an entry whose closure references React internals WITHOUT reaching the shared
 * chunk: that is an entry carrying its own copy.
 *
 * @param modules - Specifier to entry file name.
 * @param sources - Emitted file name to source text.
 * @returns The React-defining file.
 * @throws When an entry references React but cannot reach the shared chunk.
 */
export function assertSharedReactChunk(
  modules: Readonly<Record<string, string>>,
  sources: ReadonlyMap<string, string>,
): string {
  const reactFile = assertSingleReactInstance(sources);
  for (const [specifier, entry] of Object.entries(modules)) {
    if (NON_REACT_SPECIFIERS.has(specifier)) continue;
    const closure = importClosure(entry, sources);
    if (closure.has(reactFile)) continue;
    const referencesReact = [...closure].some((file) =>
      REACT_USAGE_MARKER.test(sources.get(file) ?? ""),
    );
    if (referencesReact) {
      throw new Error(`${specifier} (${entry}) references React but does not reach ${reactFile}`);
    }
  }
  return reactFile;
}

/** All string values anywhere in a package.json field (exports nest conditions). */
function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out);
  else if (value !== null && typeof value === "object") {
    for (const item of Object.values(value)) collectStrings(item, out);
  }
  return out;
}

/** Nearest package.json above a file, with its directory. */
function packageJsonFor(startFile: string): { dir: string; json: Record<string, unknown> } | null {
  let dir = path.dirname(startFile);
  for (let depth = 0; depth < 10; depth++) {
    const candidate = path.join(dir, "package.json");
    if (fs.existsSync(candidate)) {
      return {
        dir,
        json: JSON.parse(fs.readFileSync(candidate, "utf8")) as Record<string, unknown>,
      };
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * Locate `@tailwindcss/browser`'s global IIFE, if the package is installed.
 *
 * The package's exports are searched for a "global" target first, because the
 * IIFE is what a plain `<script>` needs; its main entry is the fallback.
 *
 * @param webRoot - Directory whose node_modules should contain the package.
 * @returns The file to copy, or null when the package is not installed.
 */
export function resolveTailwindBrowserEntry(webRoot: string): string | null {
  let main: string;
  try {
    main = Bun.resolveSync(PREVIEW_TAILWIND_SPECIFIER, webRoot);
  } catch {
    return null;
  }
  const pkg = packageJsonFor(main);
  if (pkg) {
    for (const target of collectStrings(pkg.json.exports)) {
      if (!/global/i.test(target)) continue;
      const candidate = path.resolve(pkg.dir, target);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return main;
}

/** Read every emitted JavaScript file into a name-to-source map. */
function readSources(files: readonly string[]): Map<string, string> {
  const sources = new Map<string, string>();
  for (const file of files) sources.set(path.basename(file), fs.readFileSync(file, "utf8"));
  return sources;
}

/**
 * Source of one entry file.
 *
 * CJS-backed modules get one static `export const` per curated name; the
 * wildcard is kept only where Bun can analyse a genuine ESM package. The
 * namespace import is what makes the CJS names reachable at all.
 */
function entrySource(module: PreviewLibModule): string {
  const specifier = JSON.stringify(module.specifier);
  if (module.namedExports === null) {
    const lines = [`export * from ${specifier};`];
    if (module.withDefault) lines.push(`export { default } from ${specifier};`);
    return `${lines.join("\n")}\n`;
  }
  const lines = [
    `import * as mod from ${specifier};`,
    ...module.namedExports.map((name) => `export const ${name} = mod.${name};`),
  ];
  if (module.withDefault) lines.push("export default mod.default;");
  return `${lines.join("\n")}\n`;
}

/** Copy the Tailwind global IIFE under a content-hashed name. */
function copyTailwindGlobal(sourceFile: string, outDir: string): string {
  const bytes = fs.readFileSync(sourceFile);
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 10);
  const name = `${PREVIEW_TAILWIND_OUTPUT_STEM}-${hash}.js`;
  fs.writeFileSync(path.join(outDir, name), bytes);
  return name;
}

/**
 * Build the preview libraries and write the manifest.
 *
 * A failed build leaves the output directory without a manifest, so the route
 * answers its typed "unavailable" error instead of serving a half-written set.
 *
 * @param options - Test-only overrides; production omits them.
 * @returns The manifest and the React-defining file.
 * @throws When bundling fails, React is duplicated, or a React entry misses it.
 */
export async function buildPreviewLibs(
  options: BuildPreviewLibsOptions = {},
): Promise<PreviewLibsBuildResult> {
  const webRoot = options.webRoot ?? WEB_ROOT;
  const outDir = options.outDir ?? PREVIEW_LIBS_DIR;
  const log =
    options.log ?? ((message: string) => process.stderr.write(`[preview-libs] ${message}\n`));

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const cacheRoot = path.join(webRoot, "node_modules", ".cache");
  fs.mkdirSync(cacheRoot, { recursive: true });
  // Deterministic, not random: the entry path appears in Bun's emitted module
  // comments, so a random directory would change every content hash on every
  // run. Keyed by output directory so parallel builds of different outputs
  // cannot share a scratch directory.
  const entryDir = path.join(
    cacheRoot,
    `tbai-preview-libs-${createHash("sha256").update(path.resolve(outDir)).digest("hex").slice(0, 8)}`,
  );
  fs.rmSync(entryDir, { recursive: true, force: true });
  fs.mkdirSync(entryDir, { recursive: true });

  try {
    const entrypoints = PREVIEW_LIB_MODULES.map((module) => {
      const file = path.join(entryDir, `${module.name}.ts`);
      fs.writeFileSync(file, entrySource(module));
      return file;
    });

    const result = await Bun.build({
      entrypoints,
      outdir: outDir,
      target: "browser",
      format: "esm",
      splitting: true,
      naming: "[name]-[hash].[ext]",
    });
    if (!result.success) {
      throw new Error(
        `preview-libs bundle failed:\n${result.logs.map((entry) => String(entry)).join("\n")}`,
      );
    }

    // Longest name first: "react-dom-client" must claim its output before
    // "react-dom" or "react" can prefix-match it.
    const entryOutputs = result.outputs.filter((output) => output.kind === "entry-point");
    const claimed = new Set<string>();
    const modules: Record<string, string> = {};
    for (const module of [...PREVIEW_LIB_MODULES].sort((a, b) => b.name.length - a.name.length)) {
      const match = entryOutputs.find(
        (output) =>
          !claimed.has(output.path) && path.basename(output.path).startsWith(`${module.name}-`),
      );
      if (!match) throw new Error(`no emitted entry for ${module.specifier} (${module.name})`);
      claimed.add(match.path);
      modules[module.specifier] = path.basename(match.path);
    }

    const emitted = result.outputs
      .filter((output) => output.path.endsWith(".js"))
      .map((output) => path.basename(output.path));
    const sources = readSources(emitted.map((file) => path.join(outDir, file)));
    const reactDefinitionFile = assertSharedReactChunk(modules, sources);

    const globals: Record<string, string> = {};
    const tailwindEntry =
      options.tailwindBrowserEntry === undefined
        ? resolveTailwindBrowserEntry(webRoot)
        : options.tailwindBrowserEntry;
    if (tailwindEntry === null) {
      log("skipping @tailwindcss/browser (not installed)");
    } else {
      globals[PREVIEW_TAILWIND_SPECIFIER] = copyTailwindGlobal(tailwindEntry, outDir);
    }

    const manifest: PreviewLibsManifest = {
      version: 1,
      modules,
      globals,
      files: [...emitted, ...Object.values(globals)].sort(),
    };
    const manifestPath = path.join(outDir, PREVIEW_LIBS_MANIFEST_NAME);
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    log(
      `${emitted.length} files, ${PREVIEW_LIB_MODULES.length} modules, React in ${reactDefinitionFile}`,
    );
    return { manifestPath, manifest, reactDefinitionFile };
  } finally {
    fs.rmSync(entryDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    await buildPreviewLibs();
  } catch (error) {
    console.error(`[preview-libs] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
