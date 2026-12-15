/** submitResponse may only run from an explicit Button press. */
import { describe, expect, it } from "bun:test";
import type { Spec } from "@json-render/core";
import { confineSubmitBindings } from "@web/features/genui/confineSubmitBindings.ts";

const spec = (elements: Record<string, unknown>): Spec =>
  ({ root: "main", elements }) as unknown as Spec;

describe("confineSubmitBindings", () => {
  it("keeps submitResponse on a Button press", () => {
    const result = confineSubmitBindings(
      spec({ main: { type: "Button", props: {}, on: { press: { action: "submitResponse" } } } }),
    );
    expect(result.spec.elements.main?.on?.press).toEqual({ action: "submitResponse" });
    expect(result.warnings).toEqual([]);
  });

  it("removes submitResponse from watchers and non-press events", () => {
    const result = confineSubmitBindings(
      spec({
        main: {
          type: "Stack",
          props: {},
          children: ["input"],
          watch: { "/choice": { action: "submitResponse" } },
        },
        input: { type: "Input", props: {}, on: { change: { action: "submitResponse" } } },
      }),
    );
    expect(result.spec.elements.main?.watch).toEqual({});
    expect(result.spec.elements.input?.on).toEqual({});
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings.join(" ")).toContain("watch");
    expect(result.warnings.join(" ")).toContain("change");
  });

  it("keeps non-side-effect actions and other events untouched", () => {
    const result = confineSubmitBindings(
      spec({
        main: {
          type: "Stack",
          props: {},
          on: { press: { action: "setState" } },
          watch: { "/x": { action: "setState" } },
        },
      }),
    );
    expect(result.spec.elements.main?.on?.press).toEqual({ action: "setState" });
    expect(result.spec.elements.main?.watch).toEqual({ "/x": { action: "setState" } });
    expect(result.warnings).toEqual([]);
  });

  it("confines every side-effect action, not only submitResponse", () => {
    const result = confineSubmitBindings(
      spec({
        main: {
          type: "Stack",
          props: {},
          watch: { "/x": { action: "copyToClipboard" } },
        },
        button: {
          type: "Button",
          props: {},
          on: { press: { action: "openUrl" } },
        },
        chained: {
          type: "Input",
          props: {},
          on: { change: { action: "setState", onSuccess: { action: "downloadFile" } } },
        },
      }),
    );
    // Press-only actions survive on a Button press...
    expect(result.spec.elements.button?.on?.press).toEqual({ action: "openUrl" });
    // ...and are stripped from watchers, other events and chained steps.
    expect(result.spec.elements.main?.watch).toEqual({});
    const chained = result.spec.elements.chained?.on?.change as { onSuccess?: unknown } | undefined;
    expect(chained?.onSuccess).toBe(undefined);
    expect(result.warnings).toHaveLength(2);
  });

  it("strips submitResponse from chained handler steps", () => {
    const result = confineSubmitBindings(
      spec({
        main: {
          type: "Stack",
          props: {},
          watch: {
            "/x": { action: "setState", onSuccess: { action: "submitResponse" } },
          },
        },
      }),
    );
    const watch = result.spec.elements.main?.watch?.["/x"] as {
      action: string;
      onSuccess?: unknown;
    };
    expect(watch.action).toBe("setState");
    expect(watch.onSuccess).toBeUndefined();
    expect(result.warnings).toHaveLength(1);
  });

  it("names the actual action removed, not always submitResponse", () => {
    const result = confineSubmitBindings(
      spec({
        main: {
          type: "Stack",
          props: {},
          watch: { "/x": { action: "openUrl", params: { url: "https://example.com" } } },
        },
      }),
    );
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("openUrl removed from watch");
    expect(result.warnings[0]).not.toContain("submitResponse removed");
  });

  it("removes only the submit entry from a mixed binding array", () => {
    const result = confineSubmitBindings(
      spec({
        main: {
          type: "Button",
          props: {},
          on: { press: [{ action: "setState" }, { action: "submitResponse" }] },
        },
      }),
    );
    // A Button press is allowed, so nothing is stripped there.
    expect(result.warnings).toEqual([]);
    const other = confineSubmitBindings(
      spec({
        input: {
          type: "Input",
          props: {},
          on: { change: [{ action: "setState" }, { action: "submitResponse" }] },
        },
      }),
    );
    expect(other.spec.elements.input?.on?.change).toEqual([{ action: "setState" }]);
  });
});
