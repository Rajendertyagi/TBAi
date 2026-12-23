import { describe, expect, it } from "bun:test";
import {
  resolveChatsTarget,
  resolveProjectTarget,
} from "@web/features/workspace/contextTargetResolution";
import type { ConversationProbe } from "@web/features/chat/state/conversationExistence";

function exists(
  id: string,
  workspaceMode: "simple" | "project",
  workspaceFolderId: string | null,
  engine: "direct" | "opencode" = "direct",
): ConversationProbe {
  return {
    status: "exists",
    data: {
      id,
      title: id,
      status: "regular",
      engine,
      workspaceMode,
      workspaceFolderId,
      opencodeAgent: null,
      opencodeModel: null,
      opencodeVariant: null,
      opencodeAutoApprove: false,
      createdAt: "",
      updatedAt: "",
    },
  };
}

const GONE: ConversationProbe = { status: "gone", data: null };
const UNKNOWN: ConversationProbe = { status: "unknown", data: null };

const PROBES = {
  "p1-new": exists("p1-new", "project", "folder-a"),
  "p1-old": exists("p1-old", "project", "folder-a"),
  p2: exists("p2", "project", "folder-b"),
  s1: exists("s1", "simple", "hidden-1"),
  s2: exists("s2", "simple", "hidden-2"),
};

describe("context strip resolution", () => {
  it("picks the first open chat of the selected project (open order is strip order)", () => {
    expect(resolveProjectTarget("folder-a", ["p2", "p1-old"], PROBES)).toEqual({
      status: "resolved",
      chat: { id: "p1-old", engine: "direct" },
    });
    expect(resolveProjectTarget("folder-b", ["p2"], PROBES)).toEqual({
      status: "resolved",
      chat: { id: "p2", engine: "direct" },
    });
  });

  it("is pending - never 'no chat' - while metadata is missing or failed", () => {
    expect(resolveProjectTarget("folder-a", ["p1-new"], {})).toEqual({ status: "pending" });
    expect(resolveProjectTarget("folder-a", ["p1-new"], { "p1-new": UNKNOWN })).toEqual({
      status: "pending",
    });
  });

  it("resolves to no chat only when every open ref is confirmed elsewhere or gone", () => {
    expect(resolveProjectTarget("folder-a", ["p2", "s1"], PROBES)).toEqual({ status: "resolved" });
    expect(resolveProjectTarget("folder-a", ["ghost"], { ghost: GONE })).toEqual({
      status: "resolved",
    });
  });

  it("resolves an old open chat beyond any list cap - there is no conversation scan", () => {
    const refs = Array.from({ length: 250 }, (_, index) => `ref-${index}`);
    const probes: Record<string, ConversationProbe> = {};
    for (const ref of refs) probes[ref] = exists(ref, "simple", `hidden-${ref}`);
    // The only project chat is the OLDEST open ref.
    probes["ref-249"] = exists("ref-249", "project", "folder-a");
    expect(resolveProjectTarget("folder-a", refs, probes)).toEqual({
      status: "resolved",
      chat: { id: "ref-249", engine: "direct" },
    });
  });

  it("matches an OpenCode project conversation like any other engine", () => {
    const probes = { oc: exists("oc", "project", "folder-a", "opencode") };
    expect(resolveProjectTarget("folder-a", ["oc"], probes)).toEqual({
      status: "resolved",
      chat: { id: "oc", engine: "opencode" },
    });
  });

  it("prefers the active standalone chat, then the first open standalone", () => {
    expect(resolveChatsTarget("s2", ["s1", "s2"], PROBES)).toEqual({
      status: "resolved",
      chat: { id: "s2", engine: "direct" },
    });
    // Active is a project chat: fall through to the first standalone.
    expect(resolveChatsTarget("p2", ["p2", "s1"], PROBES)).toEqual({
      status: "resolved",
      chat: { id: "s1", engine: "direct" },
    });
  });

  it("never treats a project chat as standalone and stays pending on unknown metadata", () => {
    expect(resolveChatsTarget(null, ["p2"], PROBES)).toEqual({ status: "resolved" });
    expect(resolveChatsTarget(null, ["s1"], {})).toEqual({ status: "pending" });
    expect(resolveChatsTarget("s1", ["s1"], { s1: UNKNOWN })).toEqual({ status: "pending" });
  });
});
