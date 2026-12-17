/**
 * Tier-1 compact GenUI guidance: small enough to ship every turn, and every
 * name it mentions must exist in the catalog (it is generated from it).
 */
import { describe, expect, it } from "bun:test";
import {
  compactPropsOf,
  GENUI_ACTION_NAMES,
  genUiComponentDefinitions,
  propNamesOf,
} from "../../../../src/shared/genui/catalog";
import {
  COMPACT_COMPONENT_NAMES,
  COMPACT_DESCRIPTION_MAX_CHARS,
  GENUI_COMPACT_INSTRUCTIONS,
} from "../../../../src/shared/genui/prompt";

const CHART_NAMES = ["BarChart", "LineChart", "AreaChart", "PieChart"] as const;

/**
 * `Component.prop` offenders for props named `on`/`onPress` in a definition
 * map. `normalizeBindings` deletes `props.on`/`props.onPress` unconditionally
 * (misplaced bindings never survive in props), so a catalog component
 * declaring either name would silently lose that prop's data.
 */
function reservedPropOffenders(
  definitions: Record<string, { readonly props?: unknown }>,
): string[] {
  const offenders: string[] = [];
  for (const [name, definition] of Object.entries(definitions)) {
    for (const propName of propNamesOf(definition)) {
      if (propName === "on" || propName === "onPress") offenders.push(`${name}.${propName}`);
    }
  }
  return offenders;
}

/** The `- ` component lines of the compact guidance. */
function componentLines(): string[] {
  return GENUI_COMPACT_INSTRUCTIONS.split("\n").filter((line) => line.startsWith("- "));
}

/**
 * Component names in one line: only the segment before the first ` (`,
 * split on `, `. A line with no ` (` falls back to the text before `:`.
 */
function namesOfLine(line: string): string[] {
  const rest = line.slice(2);
  const parenIndex = rest.indexOf(" (");
  const head = parenIndex >= 0 ? rest.slice(0, parenIndex) : (rest.split(":")[0] ?? rest);
  return head
    .split(", ")
    .map((name) => name.trim())
    .filter((name) => name !== "");
}

/** The props segment between the first `(` and its matching `)`. */
function propsSegmentOfLine(line: string): string {
  const open = line.indexOf("(");
  if (open < 0) return "";
  let depth = 0;
  for (let index = open; index < line.length; index += 1) {
    const char = line[index];
    if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) return line.slice(open + 1, index);
    }
  }
  return "";
}

/**
 * The description rendered after a component line's props segment: the text
 * after the matching `)` and `: `, or after the first `: ` on a props-less
 * line. Empty when the line carries no description.
 */
function descriptionOfLine(line: string): string {
  const open = line.indexOf("(");
  if (open < 0) {
    const colon = line.indexOf(": ");
    return colon < 0 ? "" : line.slice(colon + 2);
  }
  let depth = 0;
  for (let index = open; index < line.length; index += 1) {
    const char = line[index];
    if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) {
        const rest = line.slice(index + 1);
        return rest.startsWith(": ") ? rest.slice(2) : "";
      }
    }
  }
  return "";
}

/**
 * Extracts every prop's rendered type from a props segment, in declared
 * order. Boundaries are the next declared prop's `, name: ` marker, searched
 * sequentially from the previous prop's end: a truncated type can leave
 * braces unbalanced (so depth-based splitting loses following props), and a
 * nested field can share a top-level prop's name (ChoiceCard's options carry
 * a nested `value`), so each search must start after the previous prop.
 */
function propTypeTexts(segment: string, propNames: readonly string[]): string[] {
  const texts: string[] = [];
  let cursor = 0;
  for (let index = 0; index < propNames.length; index += 1) {
    const marker = index === 0 ? `${propNames[index] ?? ""}: ` : `, ${propNames[index] ?? ""}: `;
    const start = segment.indexOf(marker, cursor);
    if (start < 0) {
      texts.push("");
      continue;
    }
    const typeStart = start + marker.length;
    let end = segment.length;
    for (let next = index + 1; next < propNames.length; next += 1) {
      const nextIndex = segment.indexOf(`, ${propNames[next] ?? ""}: `, typeStart);
      if (nextIndex >= 0) {
        end = nextIndex;
        break;
      }
    }
    texts.push(segment.slice(typeStart, end));
    cursor = end;
  }
  return texts;
}

/**
 * Counts top-level `?` markers. A trailing `?` is the top-level marker even
 * when truncation left an inner brace unbalanced (chart `series`); any other
 * `?` counts only at nesting depth zero (`{}`, `[]`, `()`).
 */
function topLevelQuestionCount(text: string): number {
  const trailing = text.endsWith("?") ? 1 : 0;
  const body = trailing === 1 ? text.slice(0, -1) : text;
  let depth = 0;
  let count = trailing;
  for (const char of body) {
    if (char === "{" || char === "[" || char === "(") depth += 1;
    else if (char === "}" || char === "]" || char === ")") depth = Math.max(0, depth - 1);
    else if (char === "?" && depth === 0) count += 1;
  }
  return count;
}

/** Whether a schema's top level is nullable/optional (through unwrappers). */
function hasTopLevelOptional(schema: unknown): boolean {
  if (schema === null || typeof schema !== "object") return false;
  const def = (schema as { def?: Record<string, unknown> }).def;
  if (def === null || typeof def !== "object") return false;
  if (def.type === "nullable" || def.type === "optional") return true;
  if (def.type === "default" || def.type === "prefault" || def.type === "catch") {
    return hasTopLevelOptional(def.innerType);
  }
  if (def.type === "pipe") return hasTopLevelOptional(def.out);
  return false;
}

describe("GENUI_COMPACT_INSTRUCTIONS", () => {
  it("stays within the Tier-1 budget (ceiling and floor)", () => {
    expect(GENUI_COMPACT_INSTRUCTIONS.length).toBeLessThanOrEqual(2850);
    expect(GENUI_COMPACT_INSTRUCTIONS.length).toBeGreaterThanOrEqual(2400);
  });

  it("names only real catalog components, including the rare ones it points at", () => {
    const catalogued = new Set(Object.keys(genUiComponentDefinitions));
    // The invariant the length cap cannot catch: a renamed/removed component
    // must fail here instead of silently shrinking Tier 1.
    for (const name of COMPACT_COMPONENT_NAMES) expect(catalogued.has(name)).toBe(true);
    for (const name of ["Tabs", "Dialog", "Drawer", "Slider"]) {
      expect(catalogued.has(name)).toBe(true);
      expect(GENUI_COMPACT_INSTRUCTIONS).toContain(name);
    }
  });

  it("mentions only catalogued component names", () => {
    const catalogued = new Set(Object.keys(genUiComponentDefinitions));
    const mentioned = [...GENUI_COMPACT_INSTRUCTIONS.matchAll(/^- ([A-Za-z]+)/gm)].map(
      (match) => match[1] ?? "",
    );
    expect(mentioned.length).toBeGreaterThan(0);
    for (const name of mentioned) expect(catalogued.has(name)).toBe(true);
  });

  it("mentions only real action names", () => {
    for (const action of [
      "submitResponse",
      "copyToClipboard",
      "openUrl",
      "showToast",
      "downloadFile",
    ]) {
      expect(GENUI_ACTION_NAMES).toContain(action);
      expect(GENUI_COMPACT_INSTRUCTIONS).toContain(action);
    }
  });

  it("declares no prop named on or onPress in any catalog component (P2-6 guard)", () => {
    // normalizeBindings deletes props.on/props.onPress unconditionally, so a
    // future upstream prop of either name would collide and lose its data.
    expect(reservedPropOffenders(genUiComponentDefinitions)).toEqual([]);
  });

  it("the on/onPress guard discriminates: a synthetic on/onPress prop is caught", () => {
    const synthetic = {
      Synthetic: { props: { shape: { on: {}, onPress: {}, label: {} } } },
    };
    // propNamesOf surfaces the reserved names (the guard's input), and the
    // same offender scan used for the real catalog flags exactly those two.
    expect(propNamesOf(synthetic.Synthetic)).toEqual(["on", "onPress", "label"]);
    expect(reservedPropOffenders(synthetic)).toEqual(["Synthetic.on", "Synthetic.onPress"]);
  });

  it("names the fence language and points at the full reference", () => {
    expect(GENUI_COMPACT_INSTRUCTIONS).toContain("```spec");
    // Mode-neutral on purpose: the same text serves OpenCode (skill) and
    // Direct (toggle), so it must not name an OpenCode-only path.
    expect(GENUI_COMPACT_INSTRUCTIONS).toContain("full GenUI reference");
    expect(GENUI_COMPACT_INSTRUCTIONS).not.toContain("references/catalog.md");
  });

  it("carries the Gantt guardrail (the mermaid crash triggers)", () => {
    // Content pin, not just a length pin: a reword that keeps the byte budget
    // but drops the rule must fail. ':' in task names, '%' progress fields and
    // multi-id 'after' lists are the mermaid#8123/#8188 crash triggers.
    expect(GENUI_COMPACT_INSTRUCTIONS).toContain("Gantt diagrams");
    expect(GENUI_COMPACT_INSTRUCTIONS).toContain("must not contain ':'");
    expect(GENUI_COMPACT_INSTRUCTIONS).toContain("'%'");
    expect(GENUI_COMPACT_INSTRUCTIONS).toContain("single task id");
  });

  it("names every compact component exactly once across its lines", () => {
    for (const name of COMPACT_COMPONENT_NAMES) {
      expect(GENUI_COMPACT_INSTRUCTIONS).toContain(name);
    }
    const collected = componentLines().flatMap(namesOfLine);
    expect(new Set(collected)).toEqual(new Set(COMPACT_COMPONENT_NAMES));
    expect(collected).toHaveLength(COMPACT_COMPONENT_NAMES.length);
  });

  it("shows every declared prop name of every compact component in declared order", () => {
    const definitions: Record<string, { readonly props?: unknown }> = genUiComponentDefinitions;
    const lines = componentLines();
    for (const name of COMPACT_COMPONENT_NAMES) {
      const definition = definitions[name];
      expect(definition).toBeDefined();
      const line = lines.find((candidate) => namesOfLine(candidate).includes(name));
      expect(line).toBeDefined();
      const segment = propsSegmentOfLine(line ?? "");
      // Positional walk: each declared name must appear at its own position,
      // searched sequentially from the previous prop's end. A non-positional
      // search would let a nested same-named field (ChoiceCard's options
      // carry a nested `value`) satisfy a missing top-level prop.
      let cursor = 0;
      for (const [index, propName] of propNamesOf(definition ?? {}).entries()) {
        const marker = index === 0 ? `${propName}: ` : `, ${propName}: `;
        const found = segment.indexOf(marker, cursor);
        expect(found).toBeGreaterThanOrEqual(0);
        if (index === 0) expect(found).toBe(0);
        cursor = found + marker.length;
      }
    }
  });

  it("marks top-level optionality with exactly one ? (and none when required)", () => {
    const definitions: Record<string, { props: { shape: Record<string, unknown> } }> =
      genUiComponentDefinitions;
    const lines = componentLines();
    for (const name of COMPACT_COMPONENT_NAMES) {
      const shape = definitions[name]?.props.shape ?? {};
      const propNames = Object.keys(shape);
      const line = lines.find((candidate) => namesOfLine(candidate).includes(name));
      const segment = propsSegmentOfLine(line ?? "");
      const typeTexts = propTypeTexts(segment, propNames);
      for (const [index, propName] of propNames.entries()) {
        const typeText = typeTexts[index] ?? "";
        expect(typeText).not.toBe("");
        expect(topLevelQuestionCount(typeText)).toBe(hasTopLevelOptional(shape[propName]) ? 1 : 0);
      }
    }
  });

  it("renders the four charts as one merged line with identical props", () => {
    const rendered = CHART_NAMES.map((name) => compactPropsOf(genUiComponentDefinitions[name]));
    for (const props of rendered) expect(props).toBe(rendered[0]);

    const lines = componentLines();
    const merged = lines.find((line) => namesOfLine(line).length === CHART_NAMES.length);
    expect(merged).toBeDefined();
    expect(new Set(namesOfLine(merged ?? ""))).toEqual(new Set(CHART_NAMES));
    expect(merged?.startsWith("- BarChart, LineChart, AreaChart, PieChart (")).toBe(true);
    for (const name of CHART_NAMES) {
      expect(lines.some((line) => line.startsWith(`- ${name} (`))).toBe(false);
    }
  });

  it("keeps every component description within the cap (chart line excepted)", () => {
    // The merged chart line carries a fixed description that bypasses
    // shortDescription; it is the documented exception to the cap. Every
    // other line's rendered description must fit COMPACT_DESCRIPTION_MAX_CHARS.
    const chartDescription = "Charts from labelled values (data: [{label, value}]).";
    expect(chartDescription.length).toBeGreaterThan(COMPACT_DESCRIPTION_MAX_CHARS);
    for (const line of componentLines()) {
      const description = descriptionOfLine(line);
      const names = namesOfLine(line);
      const isChartLine =
        names.length === CHART_NAMES.length &&
        names.every((name) => (CHART_NAMES as readonly string[]).includes(name));
      if (isChartLine) {
        expect(description).toBe(chartDescription);
        continue;
      }
      expect(description.length).toBeLessThanOrEqual(COMPACT_DESCRIPTION_MAX_CHARS);
    }
  });
});
