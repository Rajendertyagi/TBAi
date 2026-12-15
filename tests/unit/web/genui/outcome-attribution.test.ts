/** Send-outcome attribution: the cases the DOM harness cannot stage. */
import { describe, expect, it } from "bun:test";
import { attributeOutcome, isConfirmedSuccess } from "@web/features/genui/outcomeAttribution.ts";

const user = (id: string) => ({ id, role: "user" });
const reply = (id: string, type: string, reason?: string) => ({
  id,
  role: "assistant",
  status: type === "incomplete" ? { type, reason } : { type },
});

describe("attributeOutcome", () => {
  it("stays pending while a run is in flight", () => {
    expect(
      attributeOutcome({ userMessageId: "u1", messageCountAtSend: 2 }, [user("u1")], true),
    ).toBe("pending");
  });

  it("ignores a pre-existing error before the submitted message", () => {
    const record = { userMessageId: "u2", messageCountAtSend: 3 };
    const messages = [reply("a1", "incomplete", "error"), user("u1"), user("u2")];
    expect(attributeOutcome(record, messages, false)).toBe("pending");
  });

  it("fails on an error reply after the message and clears on a complete one", () => {
    const record = { userMessageId: "u2", messageCountAtSend: 3 };
    expect(attributeOutcome(record, [user("u2"), reply("a2", "incomplete", "error")], false)).toBe(
      "failed",
    );
    expect(attributeOutcome(record, [user("u2"), reply("a2", "complete")], false)).toBe("cleared");
  });

  it("clears on a non-error incomplete reply (cancelled/length)", () => {
    const record = { userMessageId: "u1", messageCountAtSend: 2 };
    expect(
      attributeOutcome(record, [user("u1"), reply("a1", "incomplete", "cancelled")], false),
    ).toBe("cleared");
    expect(attributeOutcome(record, [user("u1"), reply("a1", "incomplete", "length")], false)).toBe(
      "cleared",
    );
  });

  it("does not attribute an unrelated error after a completed reply", () => {
    const record = { userMessageId: "u1", messageCountAtSend: 2 };
    const messages = [
      user("u1"),
      reply("a1", "complete"),
      user("u2"),
      reply("a2", "incomplete", "error"),
    ];
    // The first assistant after u1 is its completed reply.
    expect(attributeOutcome(record, messages, false)).toBe("cleared");
  });

  it("falls back to the length floor when the user message is missing", () => {
    const record = { userMessageId: "u1", messageCountAtSend: 4 };
    // Nothing at or after the floor yet.
    expect(attributeOutcome(record, [user("u0"), reply("a0", "complete")], false)).toBe("pending");
    // A reply at the floor is attributed.
    expect(
      attributeOutcome(
        record,
        [
          user("u0"),
          reply("a0", "complete"),
          user("u1"),
          reply("a1", "complete"),
          reply("a2", "complete"),
        ],
        false,
      ),
    ).toBe("cleared");
  });
});

describe("isConfirmedSuccess", () => {
  const record = { userMessageId: "u1", messageCountAtSend: 1 };

  it("is true only for a completed attributed reply", () => {
    expect(isConfirmedSuccess(record, [user("u1"), reply("a1", "complete")], false)).toBe(true);
    expect(
      isConfirmedSuccess(record, [user("u1"), reply("a1", "incomplete", "error")], false),
    ).toBe(false);
    // Cancelled/length end the turn but are NOT confirmed successes: a draft
    // must survive them.
    expect(
      isConfirmedSuccess(record, [user("u1"), reply("a1", "incomplete", "cancelled")], false),
    ).toBe(false);
    expect(
      isConfirmedSuccess(record, [user("u1"), reply("a1", "incomplete", "length")], false),
    ).toBe(false);
    expect(isConfirmedSuccess(record, [user("u1"), reply("a1", "running")], false)).toBe(false);
    expect(isConfirmedSuccess(record, [user("u1")], false)).toBe(false);
    expect(isConfirmedSuccess(null, [user("u1"), reply("a1", "complete")], false)).toBe(false);
    expect(isConfirmedSuccess(record, [user("u1"), reply("a1", "complete")], true)).toBe(false);
  });
});
