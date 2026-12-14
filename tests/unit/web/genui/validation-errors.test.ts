/** Validation resolves visibility exactly like the renderer (no false blocks). */
import { describe, expect, it } from "bun:test";
import type { Spec } from "@json-render/core";
import { validationErrors } from "@web/features/genui/submitResponse.ts";

const email = (extra: Record<string, unknown> = {}) => ({
  type: "Input",
  props: {
    value: { $bindState: "/email" },
    label: "Email",
    name: "email",
    checks: [{ type: "required", message: "Email is required" }],
    ...extra,
  },
  children: [],
});

function spec(elements: Record<string, unknown>): Spec {
  return { root: "main", elements } as never;
}

describe("validationErrors visibility", () => {
  it("does not block on a hidden conditional section's required field", () => {
    const elements = {
      main: { type: "Stack", props: {}, children: ["email"] },
      email: email(),
    };
    const hidden: Spec = {
      ...spec(elements),
      elements: {
        ...elements,
        email: { ...elements.email, visible: { $state: "/showEmail", eq: true } },
      } as never,
    };
    expect(validationErrors(hidden, { showEmail: false, email: "" })).toEqual([]);
    // When the section is visible, the same required field blocks.
    expect(validationErrors(hidden, { showEmail: true, email: "" })).toContain("Email is required");
  });

  it("resolves a check's enabled condition with visibility semantics", () => {
    const conditional = spec({
      main: { type: "Stack", props: {}, children: ["email"] },
      email: email({
        checks: [
          {
            type: "minLength",
            args: { min: 5 },
            message: "At least 5 characters",
            enabled: { $state: "/strict", eq: true },
          },
        ],
      }),
    });
    // Disabled by state: skipped, even though "abc" is too short.
    expect(validationErrors(conditional, { strict: false, email: "abc" })).toEqual([]);
    // Enabled by state: validates.
    expect(validationErrors(conditional, { strict: true, email: "abc" })).toContain(
      "At least 5 characters",
    );
  });

  it("still blocks an ordinary visible required field", () => {
    const plain = spec({
      main: { type: "Stack", props: {}, children: ["email"] },
      email: email(),
    });
    expect(validationErrors(plain, { email: "" })).toContain("Email is required");
    expect(validationErrors(plain, { email: "a@b.c" })).toEqual([]);
  });
});

it("resolves an escaped JSON Pointer key", () => {
  const escaped = spec({
    main: { type: "Stack", props: {}, children: ["email"] },
    email: email({ value: { $bindState: "/a~1b" } }),
  });
  // /a~1b is the pointer for the key "a/b".
  expect(validationErrors(escaped, { "a/b": "" })).toContain("Email is required");
  expect(validationErrors(escaped, { "a/b": "x" })).toEqual([]);
});
