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

describe("validationErrors unknown checks", () => {
  it("refuses an unknown check type instead of failing open", () => {
    const elements = {
      main: { type: "Stack", props: {}, children: ["email"] },
      email: {
        type: "Input",
        props: {
          value: { $bindState: "/email" },
          checks: [{ type: "requred", message: "typo" }],
        },
        children: [],
      },
    };
    // Upstream returns valid:true for an unknown name; a typo must not pass.
    expect(validationErrors(spec(elements), { email: "a@b.c" })).toContain(
      'email: unknown validation check "requred"',
    );
  });
});

describe("validationErrors repeat scope", () => {
  it("validates a repeated row against its own item", () => {
    const elements = {
      main: { type: "Stack", props: {}, children: ["row"], repeat: { statePath: "/rows" } },
      row: {
        type: "Input",
        props: {
          value: { $bindItem: "name" },
          checks: [{ type: "required", message: "Name is required" }],
        },
        children: [],
      },
    };
    expect(validationErrors(spec(elements), { rows: [{ name: "Grace" }] })).toEqual([]);
    expect(validationErrors(spec(elements), { rows: [{ name: "" }] })).toContain(
      "Name is required",
    );
  });

  it("skips rows hidden by the repeat's item filter", () => {
    const elements = {
      main: {
        type: "Stack",
        props: {},
        children: ["row"],
        repeat: { statePath: "/rows" },
        visible: { $item: "status", eq: "todo" },
      },
      row: {
        type: "Input",
        props: {
          value: { $bindItem: "name" },
          checks: [{ type: "required", message: "Row name required" }],
        },
        children: [],
      },
    };
    // The done row is filtered out by the renderer: its empty name must not block.
    expect(
      validationErrors(spec(elements), {
        rows: [
          { status: "todo", name: "ok" },
          { status: "done", name: "" },
        ],
      }),
    ).toEqual([]);
    // A visible row with an empty name still blocks.
    expect(validationErrors(spec(elements), { rows: [{ status: "todo", name: "" }] })).toContain(
      "Row name required",
    );
  });

  it("applies an item filter on a child INSIDE a repeat row", () => {
    const elements = {
      main: { type: "Stack", props: {}, children: ["row"], repeat: { statePath: "/rows" } },
      row: { type: "Stack", props: {}, children: ["name"] },
      name: {
        type: "Input",
        props: {
          value: { $bindItem: "name" },
          checks: [{ type: "required", message: "Name required" }],
        },
        visible: { $item: "status", eq: "todo" },
        children: [],
      },
    };
    // Only the todo row is visible: hidden done rows never block.
    expect(
      validationErrors(spec(elements), {
        rows: [
          { status: "todo", name: "" },
          { status: "done", name: "" },
        ],
      }),
    ).toHaveLength(1);
    expect(validationErrors(spec(elements), { rows: [{ status: "done", name: "" }] })).toEqual([]);
  });

  it("checks a repeat container once, not once per row", () => {
    const elements = {
      main: {
        type: "Stack",
        props: {
          value: { $state: "/x" },
          checks: [{ type: "required", message: "Container required" }],
        },
        children: ["leaf"],
        repeat: { statePath: "/rows" },
      },
      leaf: { type: "Text", props: {}, children: [] },
    };
    const errors = validationErrors(spec(elements), { x: "", rows: [{}, {}, {}] });
    expect(errors.filter((error) => error === "Container required")).toHaveLength(1);
  });

  it("validates slot content once, outside the repeated rows", () => {
    const elements = {
      main: {
        type: "Stack",
        props: {},
        children: ["leaf"],
        slots: { footer: ["foot"] },
        repeat: { statePath: "/rows" },
      },
      leaf: { type: "Text", props: {}, children: [] },
      foot: {
        type: "Input",
        props: {
          value: { $bindState: "/name" },
          checks: [{ type: "required", message: "Footer required" }],
        },
        children: [],
      },
    };
    const errors = validationErrors(spec(elements), { name: "", rows: [{}, {}, {}] });
    // The slot renders once; walking it per row would report it three times.
    expect(errors.filter((error) => error === "Footer required")).toHaveLength(1);
  });

  it("evaluates a nested repeat's visibility in the enclosing row scope", () => {
    const elements = {
      main: { type: "Stack", props: {}, children: ["inner"], repeat: { statePath: "/rows" } },
      inner: {
        type: "Stack",
        props: {},
        children: ["field"],
        repeat: { statePath: { $item: "sub" } },
        visible: { $item: "flag", eq: true },
      },
      field: {
        type: "Input",
        props: {
          value: { $bindState: "/name" },
          checks: [{ type: "required", message: "Field required" }],
        },
        children: [],
      },
    };
    const errors = validationErrors(spec(elements), {
      name: "",
      rows: [
        { flag: true, sub: [{}] },
        { flag: false, sub: [{}] },
      ],
    });
    // Only the row whose flag is true renders the inner repeat.
    expect(errors.filter((error) => error === "Field required")).toHaveLength(1);
  });

  it("validates nested repeat rows against their own item, once each", () => {
    const elements = {
      main: { type: "Stack", props: {}, children: ["group"], repeat: { statePath: "/groups" } },
      group: {
        type: "Stack",
        props: {},
        children: ["row"],
        repeat: { statePath: { $item: "rows" } },
      },
      row: {
        type: "Input",
        props: {
          value: { $bindItem: "name" },
          checks: [{ type: "required", message: "Nested name required" }],
        },
        children: [],
      },
    };
    const errors = validationErrors(spec(elements), {
      groups: [{ rows: [{ name: "ok" }] }, { rows: [{ name: "" }] }],
    });
    expect(errors).toContain("Nested name required");
    // Only the empty row reports - the filled item is validated against its
    // own value, not the parent's.
    expect(errors).toHaveLength(1);
  });
});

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

describe("validationErrors reachability", () => {
  it("(a)(b) a hidden parent blocks nothing; a visible one blocks", () => {
    const tree = spec({
      main: { type: "Card", props: {}, children: ["parent"] },
      parent: {
        type: "Card",
        props: {},
        children: ["email"],
        visible: { $state: "/show", eq: true },
      },
      email: email(),
    });
    expect(validationErrors(tree, { show: false, email: "" })).toEqual([]);
    expect(validationErrors(tree, { show: true, email: "" })).toContain("Email is required");
  });

  it("(c) visits an element in a named slot", () => {
    const tree = spec({
      main: { type: "Card", props: {}, children: [], slots: { body: ["email"] } },
      email: email(),
    });
    expect(validationErrors(tree, { email: "" })).toContain("Email is required");
  });

  it("(d) does not validate an orphan", () => {
    const tree = spec({ main: { type: "Card", props: {}, children: [] }, orphan: email() });
    expect(validationErrors(tree, { email: "" })).toEqual([]);
  });

  it("(e) survives a cyclic children reference", () => {
    const tree = spec({
      main: { type: "Card", props: {}, children: ["a"] },
      a: { type: "Card", props: {}, children: ["main"] },
    });
    expect(validationErrors(tree, {})).toEqual([]);
  });
});
