/**
 * Tier-1 action signatures: generated from the params schemas, so the guard
 * is behavioral - every name a signature claims must validate against the
 * schema, every required name must fail when omitted, and every `?` name
 * must still validate when omitted. Expected values come from the schemas
 * and pinned literals, never from re-deriving them via `actionSignature`.
 */
import { describe, expect, it } from "bun:test";
import { GENUI_ACTION_NAMES, GENUI_ACTION_PARAMS } from "../../../../src/shared/genui/catalog";
import { actionSignature, GENUI_COMPACT_INSTRUCTIONS } from "../../../../src/shared/genui/prompt";

/** Schema-valid placeholder per param name, across all five actions. */
const PARAM_PLACEHOLDERS: Readonly<Record<string, unknown>> = {
  title: "Title",
  fields: { decision: "yes" },
  text: "hello",
  label: "Label",
  url: "https://example.com",
  message: "hi",
  variant: "info",
  filename: "data.csv",
  content: "a,b\n1,2",
  mimeType: "text/csv",
};

/** One param claimed by a signature: its name and whether it carries `?`. */
interface SignatureParam {
  readonly name: string;
  readonly optional: boolean;
}

/** Parses `name(p1, p2?, ...)` into its claimed params, in order. */
function signatureParams(signature: string): SignatureParam[] {
  const open = signature.indexOf("(");
  const close = signature.lastIndexOf(")");
  expect(open).toBeGreaterThan(0);
  expect(close).toBe(signature.length - 1);
  const inner = signature.slice(open + 1, close).trim();
  if (inner === "") return [];
  return inner.split(", ").map((part) => ({
    name: part.endsWith("?") ? part.slice(0, -1) : part,
    optional: part.endsWith("?"),
  }));
}

/** Declared param names of a params schema, in schema order. */
function paramsShapeKeys(schema: unknown): string[] {
  const shape = (schema as { readonly shape?: unknown }).shape;
  if (shape === null || typeof shape !== "object") {
    throw new Error("action params schema has no shape");
  }
  return Object.keys(shape);
}

describe("GENUI_ACTION_PARAMS", () => {
  it("keys equal GENUI_ACTION_NAMES", () => {
    expect(Object.keys(GENUI_ACTION_PARAMS)).toEqual([...GENUI_ACTION_NAMES]);
  });
});

describe("actionSignature", () => {
  it("renders the five typed signatures", () => {
    expect(actionSignature("submitResponse")).toBe("submitResponse(title?, fields)");
    expect(actionSignature("copyToClipboard")).toBe("copyToClipboard(text, label?)");
    expect(actionSignature("openUrl")).toBe("openUrl(url)");
    expect(actionSignature("showToast")).toBe("showToast(message, variant?)");
    expect(actionSignature("downloadFile")).toBe("downloadFile(filename, content, mimeType?)");
  });

  it("returns the bare name for an unknown action", () => {
    expect(actionSignature("noSuchAction")).toBe("noSuchAction");
  });

  for (const actionName of GENUI_ACTION_NAMES) {
    it(`${actionName}: claimed params validate; required omissions fail`, () => {
      const schema = GENUI_ACTION_PARAMS[actionName];
      if (schema === undefined) throw new Error(`missing params schema: ${actionName}`);
      const params = signatureParams(actionSignature(actionName));
      // The signature claims exactly the schema's declared names, in order.
      expect(params.map((param) => param.name)).toEqual(paramsShapeKeys(schema));
      const full: Record<string, unknown> = {};
      for (const param of params) {
        expect(param.name in PARAM_PLACEHOLDERS).toBe(true);
        full[param.name] = PARAM_PLACEHOLDERS[param.name];
      }
      expect(schema.safeParse(full).success).toBe(true);
      for (const param of params) {
        const omitted = { ...full };
        delete omitted[param.name];
        // Required names must fail when omitted; `?` names must not.
        expect(schema.safeParse(omitted).success).toBe(param.optional);
      }
    });
  }
});

describe("GENUI_COMPACT_INSTRUCTIONS action and binding lines", () => {
  it("lists all five signatures with the one envelope example", () => {
    expect(GENUI_COMPACT_INSTRUCTIONS).toContain(
      'Actions (bind to Button.on.press only): submitResponse(title?, fields), copyToClipboard(text, label?), openUrl(url), showToast(message, variant?), downloadFile(filename, content, mimeType?) - e.g. "on": {"press": {"action": "showToast", "params": {"message": "hi"}}}.',
    );
  });

  it("states the exact binding syntax", () => {
    expect(GENUI_COMPACT_INSTRUCTIONS).toContain(
      'Bindings: {"$bindState": "/path"} on inputs, {"$state": "/path"} to read; directives are prop expressions, e.g. {"$format": "currency", "value": {"$state": "/total"}}.',
    );
  });

  it("stays within the Tier-1 budget (ceiling and floor)", () => {
    expect(GENUI_COMPACT_INSTRUCTIONS.length).toBeLessThanOrEqual(2850);
    expect(GENUI_COMPACT_INSTRUCTIONS.length).toBeGreaterThanOrEqual(2400);
  });
});
