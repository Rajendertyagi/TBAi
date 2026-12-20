/**
 * Artifact transpile service: one TSX/JSX source -> one browser ESM module.
 *
 * ## Why Bun's own APIs
 *
 * The artifact preview runs offline: its import map points at the pre-built
 * preview libraries served by `GET /api/workbench/preview-libs/*`, so the
 * compiler must leave exactly those specifiers external and must emit the
 * automatic React JSX runtime (`react/jsx-runtime`) rather than
 * `React.createElement`. `Bun.build()` over an in-memory `files` entry does
 * both; `Bun.Transpiler.scan()` supplies the exact non-type export/import
 * metadata the frontend's auto-mount resolver and "unsupported package"
 * messages read. No second transpiler and no frontend bundle weight.
 *
 * ## The import wall (why `files` cannot read the host disk)
 *
 * A virtual entry does not make the rest of the graph virtual: a relative or
 * absolute specifier would still be resolved against the real filesystem.
 * The rule is therefore a POSITIVE allowlist - exactly the import-map module
 * names - enforced twice:
 *
 * 1. `scan()` runs first and every reported import must be allowlisted
 *    (non-`import-statement` forms are refused too, except a dynamic import of
 *    an allowlisted module). A rejected source is never handed to the builder.
 * 2. The builder gets a plugin whose `onResolve` allows ONLY the virtual
 *    entrypoint and marks ONLY allowlisted specifiers external. Everything
 *    else fails closed, so a form `scan()` does not report (a `require()` of a
 *    host path, for example) still cannot reach disk.
 *
 * ## Unexported components
 *
 * `Bun.build()` tree-shakes, and `scan()` only reports exported symbols: an
 * artifact that declares a component but forgets to export anything would
 * compile to nothing the auto-mount could find. When there is neither a
 * `default` nor a PascalCase export, the last top-level PascalCase component
 * declaration is appended as `export default <Name>;`.
 *
 * ## Supersession (per caller, not process-global)
 *
 * A newer compile must never cancel an UNRELATED one: two Artifact tabs (or two
 * conversations) compile independently, and a module-global "latest" abort
 * would answer one tab's request with 409 because another tab moved on. So the
 * service keeps no cross-request state at all. The CALLER owns cancellation -
 * the browser aborts its own fetch on a version switch, Reload or unmount, and
 * the route forwards that signal (`c.req.raw.signal`). An aborted compile is
 * discarded and never writes its result into the cache; the content-hash LRU
 * still deduplicates a repeat of the same source once it has finished.
 * `Bun.build()` itself is not interruptible, so the signal is checked before
 * the build and again before the cache write.
 */
import { createHash } from "node:crypto";
import { ARTIFACT_TRANSPILE_MAX_SOURCE_CHARS } from "../../lib/validation";

/**
 * The import-map modules an artifact may import - the ENTIRE allowlist.
 *
 * This mirrors the module set the preview-libs pre-build emits and the
 * sandbox import map exposes; adding one here without adding it there would
 * compile an import the sandbox cannot resolve. `@tailwindcss/browser` is
 * deliberately absent: it is loaded as a global script, not imported.
 */
export const PREVIEW_MODULE_SPECIFIERS = [
  "react",
  "react-dom",
  "react-dom/client",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
  "lucide-react",
  "recharts",
  "clsx",
  "tailwind-merge",
] as const;

const PREVIEW_MODULE_SET: ReadonlySet<string> = new Set(PREVIEW_MODULE_SPECIFIERS);

/** Cache capacity: bounded so a long session cannot grow memory without limit. */
export const ARTIFACT_TRANSPILE_CACHE_ENTRIES = 128;

/** Longest build/scan message kept in a structured error (characters). */
const MAX_ERROR_MESSAGE_CHARS = 2_000;

/** Fence language of an artifact source. */
export type ArtifactLanguage = "tsx" | "jsx";

/** One request: a complete source, never a streaming fence. */
export interface ArtifactTranspileInput {
  readonly code: string;
  readonly language?: ArtifactLanguage;
  /** Aborted when the caller goes away; an aborted compile is discarded. */
  readonly signal?: AbortSignal;
}

/** A successful compile: browser ESM plus the scanner's metadata. */
export interface ArtifactTranspileSuccess {
  readonly code: string;
  /** Non-type export names, exactly as `Bun.Transpiler.scan()` reports them. */
  readonly exports: readonly string[];
  /** Non-type imports (specifier + kind), exactly as `scan()` reports them. */
  readonly imports: readonly Bun.Import[];
}

/** Why a source could not be compiled. */
export type ArtifactTranspileErrorKind = "syntax" | "unsupported-import" | "size";

/**
 * Structured compile failure. It is the response body, so the artifact pane
 * can render it and "Fix with AI" can quote it - never a generic 500.
 */
export interface ArtifactTranspileError {
  readonly kind: ArtifactTranspileErrorKind;
  readonly message: string;
  /** 1-based source position, when the compiler reported one. */
  readonly line?: number;
  readonly column?: number;
  /** The offending import specifier for `unsupported-import`. */
  readonly specifier?: string;
}

/** Every outcome; `superseded` means the caller aborted this compile. */
export type ArtifactTranspileOutcome =
  | { readonly status: "ok"; readonly result: ArtifactTranspileSuccess }
  | { readonly status: "error"; readonly error: ArtifactTranspileError }
  | { readonly status: "superseded" };

/** What the compiler seam receives. */
export interface ArtifactCompileInput {
  readonly entrypoint: string;
  readonly source: string;
}

/** Compiler seam: production is the Bun build, tests inject fakes. */
export type ArtifactCompile = (input: ArtifactCompileInput) => Promise<string>;

/** Test-only overrides; production takes the defaults. */
export interface ArtifactTranspilerOptions {
  readonly maxCacheEntries?: number;
  readonly compile?: ArtifactCompile;
}

/** The service contract the route drives. */
export interface ArtifactTranspiler {
  /** Compile one artifact source; only the caller's own abort discards it. */
  transpile(input: ArtifactTranspileInput): Promise<ArtifactTranspileOutcome>;
  /** Entries currently cached (observability and tests). */
  cacheSize(): number;
}

/**
 * Small LRU map: `get` refreshes recency, `set` evicts the oldest entry once
 * the capacity is exceeded. Insertion order of a `Map` is the recency order.
 */
class LruCache<V> {
  readonly #capacity: number;
  readonly #entries = new Map<string, V>();

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new Error(`invalid LRU capacity: ${capacity}`);
    }
    this.#capacity = capacity;
  }

  get size(): number {
    return this.#entries.size;
  }

  get(key: string): V | undefined {
    const value = this.#entries.get(key);
    if (value === undefined) return undefined;
    this.#entries.delete(key);
    this.#entries.set(key, value);
    return value;
  }

  set(key: string, value: V): void {
    this.#entries.delete(key);
    this.#entries.set(key, value);
    while (this.#entries.size > this.#capacity) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
  }
}

/** Fixed virtual entrypoint; never cwd-relative or a compiled-runtime path. */
function virtualEntrypoint(language: ArtifactLanguage): string {
  return language === "jsx" ? "/virtual/artifact.jsx" : "/virtual/artifact.tsx";
}

/** Whether a specifier is one of the import-map module names. */
function isAllowedPreviewSpecifier(specifier: string): boolean {
  return PREVIEW_MODULE_SET.has(specifier);
}

/**
 * Whether a scan-reported import form may pass, given its specifier.
 *
 * Static imports are the normal form. A dynamic import is allowed only for an
 * allowlisted module (it is externalized and the import map resolves it at
 * runtime); `require`-family, CSS `@import`, URL tokens and the rest are
 * refused even for an allowlisted path - they are not the artifact module
 * contract.
 */
function isAllowedImportKind(kind: Bun.ImportKind, specifier: string): boolean {
  if (kind === "import-statement") return true;
  return kind === "dynamic-import" && isAllowedPreviewSpecifier(specifier);
}

/**
 * The last top-level PascalCase component declaration, or null.
 *
 * "Top level" is column 0 - an indented declaration is inside something.
 * Block comments are stripped first so a commented-out component is not
 * chosen. The declaration forms are the ones the plan names:
 * `function Foo`, `class Foo`, `const|let|var Foo`.
 */
export function findLastTopLevelComponent(source: string): string | null {
  const withoutBlockComments = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const declaration =
    /^(?:export\s+)?(?:async\s+)?(?:function|class|const|let|var)\s+([A-Z][A-Za-z0-9_$]*)/;
  let last: string | null = null;
  for (const line of withoutBlockComments.split(/\r?\n/)) {
    const match = declaration.exec(line);
    if (match?.[1] !== undefined) last = match[1];
  }
  return last;
}

/**
 * Append `export default <component>;` when nothing would be mountable.
 *
 * A source that already exports `default` or any PascalCase name is left
 * alone: the frontend resolver already has a candidate.
 */
export function withAutoExport(source: string, exports: readonly string[]): string {
  const hasMountableExport =
    exports.includes("default") || exports.some((name) => /^[A-Z]/.test(name));
  if (hasMountableExport) return source;
  const component = findLastTopLevelComponent(source);
  if (component === null) return source;
  return `${source}\n\nexport default ${component};\n`;
}

/** Truncate compiler text so an error body stays bounded. */
function boundedMessage(message: string): string {
  return message.length > MAX_ERROR_MESSAGE_CHARS
    ? `${message.slice(0, MAX_ERROR_MESSAGE_CHARS)}…`
    : message;
}

function sizeError(): ArtifactTranspileError {
  return {
    kind: "size",
    message: `Artifact source exceeds the ${ARTIFACT_TRANSPILE_MAX_SOURCE_CHARS} character limit.`,
  };
}

/** The structured too-large error, shared by the schema check and the service. */
export function artifactSizeLimitError(): ArtifactTranspileError {
  return sizeError();
}

function unsupportedImport(specifier: string, form?: Bun.ImportKind): ArtifactTranspileError {
  const reason =
    form === undefined || form === "import-statement"
      ? `"${boundedMessage(specifier)}" is not available in the artifact preview.`
      : `"${boundedMessage(specifier)}" cannot be loaded with ${form}; use a static import.`;
  return {
    kind: "unsupported-import",
    message: `${reason} Allowed modules: ${PREVIEW_MODULE_SPECIFIERS.join(", ")}.`,
    specifier,
  };
}

function syntaxError(message: string, line?: number, column?: number): ArtifactTranspileError {
  return {
    kind: "syntax",
    message: boundedMessage(message),
    ...(line === undefined ? {} : { line }),
    ...(column === undefined ? {} : { column }),
  };
}

/** Refuse every scan-reported import that is not the import-map contract. */
function validateImports(imports: readonly Bun.Import[]): ArtifactTranspileError | null {
  for (const entry of imports) {
    if (!isAllowedPreviewSpecifier(entry.path)) return unsupportedImport(entry.path);
    if (!isAllowedImportKind(entry.kind, entry.path)) {
      return unsupportedImport(entry.path, entry.kind);
    }
  }
  return null;
}

/** Scan with a fresh transpiler per call; the loader follows the fence language. */
function scanSource(
  code: string,
  language: ArtifactLanguage,
): { exports: string[]; imports: Bun.Import[] } {
  return new Bun.Transpiler({ loader: language }).scan(code);
}

/** A specifier the builder plugin refused, with the form that requested it. */
interface BlockedImport {
  readonly path: string;
  readonly kind: Bun.ImportKind;
}

/** A compile failure carrying the evidence the error mapper needs. */
class ArtifactCompileError extends Error {
  constructor(
    readonly blockedImports: readonly BlockedImport[],
    readonly logs: readonly (BuildMessage | ResolveMessage)[],
  ) {
    super("artifact compilation failed");
    this.name = "ArtifactCompileError";
  }
}

function isResolveMessage(value: unknown): value is ResolveMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { specifier?: unknown }).specifier === "string"
  );
}

function isBuildMessage(value: unknown): value is BuildMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { message?: unknown }).message === "string"
  );
}

/** The error objects a thrown `Bun.build` failure carries, when it carries any. */
function logsFromThrown(error: unknown): (BuildMessage | ResolveMessage)[] {
  const candidates = (error as { errors?: unknown } | null)?.errors;
  if (!Array.isArray(candidates)) return [];
  return candidates.filter(
    (entry): entry is BuildMessage | ResolveMessage =>
      isResolveMessage(entry) || isBuildMessage(entry),
  );
}

/** Map a compile failure to the structured body the artifact pane renders. */
function toTranspileError(error: unknown): ArtifactTranspileError {
  // `Bun.Transpiler.scan()` throws a raw BuildMessage on unparseable source.
  if (isBuildMessage(error) && error.position) {
    return syntaxError(error.message, error.position.line, error.position.column);
  }
  if (error instanceof ArtifactCompileError) {
    const blocked = error.blockedImports[0];
    if (blocked !== undefined) return unsupportedImport(blocked.path, blocked.kind);
    for (const log of error.logs) {
      if (isResolveMessage(log)) return unsupportedImport(log.specifier);
    }
    for (const log of error.logs) {
      if (isBuildMessage(log) && log.position) {
        return syntaxError(log.message, log.position.line, log.position.column);
      }
    }
    const first = error.logs[0];
    if (first !== undefined) return syntaxError(first.message);
    return syntaxError("The artifact could not be compiled.");
  }
  if (error instanceof Error) return syntaxError(error.message);
  return syntaxError(String(error));
}

/**
 * The production compiler: one in-memory `Bun.build` with the React JSX
 * runtime, the import-map modules external, and a plugin that refuses every
 * other specifier.
 *
 * This function is the live reference that keeps Bun's bundler in the
 * compiled executable - it is reachable from the route through the default
 * singleton, never dead or test-only.
 */
async function compileArtifact(input: ArtifactCompileInput): Promise<string> {
  const blockedImports: BlockedImport[] = [];
  const plugin: Bun.BunPlugin = {
    name: "artifact-import-map-only",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, (args) => {
        if (args.path === input.entrypoint) return { path: input.entrypoint };
        if (!isAllowedPreviewSpecifier(args.path) || !isAllowedImportKind(args.kind, args.path)) {
          blockedImports.push({ path: args.path, kind: args.kind });
          // `path` is required by the result type, but the errors abort the
          // build before anything is loaded from it - proven by the host-file
          // test, which names a real temp file and never gets its content.
          // `text` is the bun-types 1.5 field for a plugin message; the runtime
          // surfaces it as the BuildMessage's `.message` (probed on 1.5.0).
          return {
            path: args.path,
            errors: [{ text: `"${args.path}" is not in the preview import map` }],
          };
        }
        return { path: args.path, external: true };
      });
    },
  };

  try {
    const result = await Bun.build({
      entrypoints: [input.entrypoint],
      files: { [input.entrypoint]: input.source },
      target: "browser",
      format: "esm",
      external: [...PREVIEW_MODULE_SPECIFIERS],
      plugins: [plugin],
      jsx: { runtime: "automatic", importSource: "react" },
      // The externals are the production preview-lib builds.
      define: { "process.env.NODE_ENV": '"production"' },
    });
    if (!result.success) throw new ArtifactCompileError(blockedImports, result.logs);
    const output =
      result.outputs.find((entry) => entry.kind === "entry-point") ?? result.outputs[0];
    if (!output) throw new ArtifactCompileError(blockedImports, []);
    return await output.text();
  } catch (error) {
    if (error instanceof ArtifactCompileError) throw error;
    throw new ArtifactCompileError(blockedImports, logsFromThrown(error));
  }
}

/**
 * Build one transpiler instance.
 *
 * @param options - Test-only overrides; production omits them.
 * @returns The service the route uses.
 */
export function createArtifactTranspiler(
  options: ArtifactTranspilerOptions = {},
): ArtifactTranspiler {
  const cache = new LruCache<ArtifactTranspileSuccess>(
    options.maxCacheEntries ?? ARTIFACT_TRANSPILE_CACHE_ENTRIES,
  );
  const compile = options.compile ?? compileArtifact;

  return {
    cacheSize: () => cache.size,

    async transpile(input) {
      if (input.code.length > ARTIFACT_TRANSPILE_MAX_SOURCE_CHARS) {
        return { status: "error", error: sizeError() };
      }
      const language = input.language ?? "tsx";
      const cacheKey = createHash("sha256")
        .update(language)
        .update("\0")
        .update(input.code)
        .digest("hex");
      // Cancellation belongs to THIS request only: the caller's signal is
      // never forwarded to another compile.
      const signal = input.signal;
      if (signal?.aborted) return { status: "superseded" };

      const cached = cache.get(cacheKey);
      if (cached !== undefined) return { status: "ok", result: cached };

      let scanned: { exports: string[]; imports: Bun.Import[] };
      try {
        scanned = scanSource(input.code, language);
      } catch (error) {
        return { status: "error", error: toTranspileError(error) };
      }
      const importError = validateImports(scanned.imports);
      if (importError) return { status: "error", error: importError };

      const source = withAutoExport(input.code, scanned.exports);
      const metadata = source === input.code ? scanned : scanSource(source, language);

      let code: string;
      try {
        code = await compile({ entrypoint: virtualEntrypoint(language), source });
      } catch (error) {
        if (signal?.aborted) return { status: "superseded" };
        return { status: "error", error: toTranspileError(error) };
      }
      // An aborted request must never populate the cache: its result belongs
      // to a version the user already left.
      if (signal?.aborted) return { status: "superseded" };

      const result: ArtifactTranspileSuccess = Object.freeze({
        code,
        exports: Object.freeze([...metadata.exports]),
        imports: Object.freeze(
          metadata.imports.map((entry) => Object.freeze({ kind: entry.kind, path: entry.path })),
        ),
      });
      cache.set(cacheKey, result);
      return { status: "ok", result };
    },
  };
}

/** Process-wide instance the workbench route uses. */
export const artifactTranspiler = createArtifactTranspiler();
