/**
 * Asserts the GenUI chart chunk separation in the built web bundle.
 *
 * Recharts must live ONLY in the nested lazy ChartKit chunk: a future static
 * import would silently hoist it into the entry or the outer GenUI chunk,
 * and no typecheck or unit test would notice. This check runs in `verify`
 * after the build and fails unless exactly one emitted chunk - the ChartKit
 * one - contains the recharts marker.
 *
 * Usage: bun scripts/check-chart-chunk.ts [assetsDir]
 * (defaults to dist/web/assets, the `build:web` output)
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const MARKER = "recharts";
const EXPECTED_CHUNK_PREFIX = "ChartKit-";

const dir = path.resolve(process.argv[2] ?? path.join(process.cwd(), "dist", "web", "assets"));
if (!existsSync(dir)) {
  console.error(`chart-chunk check: no assets directory at ${dir} (run bun run build:web first)`);
  process.exit(1);
}

const chunks = readdirSync(dir).filter((name) => name.endsWith(".js"));
const hits = chunks.filter((name) => readFileSync(path.join(dir, name), "utf8").includes(MARKER));

if (hits.length === 0) {
  console.error(
    `chart-chunk check: no chunk contains "${MARKER}" - charts are missing from the build`,
  );
  process.exit(1);
}
if (hits.length > 1 || !hits[0]?.startsWith(EXPECTED_CHUNK_PREFIX)) {
  console.error(
    `chart-chunk check: "${MARKER}" must appear only in the ${EXPECTED_CHUNK_PREFIX}* chunk, found in: ${hits.join(", ")}`,
  );
  process.exit(1);
}
console.log(
  `chart-chunk check: "${MARKER}" isolated in ${hits[0]} (${chunks.length} chunks scanned)`,
);
