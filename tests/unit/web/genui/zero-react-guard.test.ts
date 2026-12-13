/**
 * Zero-React guard for the shared GenUI modules (promised by the src/shared ADR).
 *
 * The backend TypeScript program compiles `src/shared/genui`, so it may not
 * reach React at all: no React/JSX-runtime imports, no bare `@json-render/react`
 * or `@json-render/shadcn` (only the schema-only `/schema` and `/catalog`
 * entries), and no `.tsx` files.
 */
import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../../../helpers/repo-root";

const SHARED_GENUI_DIR = path.join(REPO_ROOT, "src", "shared", "genui");

const FORBIDDEN: ReadonlyArray<{ readonly name: string; readonly pattern: RegExp }> = [
  { name: "react", pattern: /from\s+["']react["']/ },
  { name: "react/jsx-runtime", pattern: /from\s+["']react\/jsx-runtime["']/ },
  { name: "react-dom", pattern: /from\s+["']react-dom/ },
  { name: "bare @json-render/react", pattern: /from\s+["']@json-render\/react["']/ },
  { name: "bare @json-render/shadcn", pattern: /from\s+["']@json-render\/shadcn["']/ },
];

describe("src/shared/genui stays zero-React", () => {
  const files = fs
    .readdirSync(SHARED_GENUI_DIR)
    .filter((file) => file.endsWith(".ts") || file.endsWith(".tsx"));

  it("has sources to scan", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it("contains no .tsx files", () => {
    expect(files.filter((file) => file.endsWith(".tsx"))).toEqual([]);
  });

  it("imports no React and only schema-only json-render entries", () => {
    const violations: string[] = [];
    for (const file of files) {
      const source = fs.readFileSync(path.join(SHARED_GENUI_DIR, file), "utf8");
      for (const rule of FORBIDDEN) {
        if (rule.pattern.test(source)) violations.push(`${file}: ${rule.name}`);
      }
    }
    expect(violations).toEqual([]);
  });
});
