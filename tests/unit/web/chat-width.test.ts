import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../../helpers/repo-root";
import {
  CHAT_WIDTHS,
  CHAT_WIDTH_ORDER,
  DEFAULT_CHAT_WIDTH,
  chatColumnWidth,
  isChatWidth,
  type ChatWidth,
} from "@web/config/chat";
import { migratePersisted } from "@web/features/desktop/state/desktopLayout";
import { RIGHT_PANEL_DEFAULT_WIDTH, SIDEBAR_DEFAULT_WIDTH } from "@web/lib/window-chrome";

/**
 * Guards for the chat-width preference and local desktop layout persistence.
 * Shared desktop fields are SQLite-authoritative; only the sidebar and
 * workbench geometry (widths and visibility) persists locally - per-scope
 * workbench tabs live in `rightPanelStore`, not here.
 */

describe("chat width settings", () => {
  it("offers exactly the three widths, in narrow → wide order", () => {
    expect(CHAT_WIDTH_ORDER).toEqual(["narrow", "comfortable", "wide"]);
    const labelled = Object.keys(CHAT_WIDTHS) as ChatWidth[];
    expect([...CHAT_WIDTH_ORDER].sort()).toEqual(labelled.sort());
  });

  it("keeps Comfortable at the composer's historical width", () => {
    expect(DEFAULT_CHAT_WIDTH).toBe("comfortable");
    expect(CHAT_WIDTHS.comfortable.px).toBe(768);
    expect(chatColumnWidth("comfortable")).toBe(768);
  });

  it("increases strictly from narrow to wide", () => {
    const widths = CHAT_WIDTH_ORDER.map(chatColumnWidth);
    expect(widths).toEqual([640, 768, 1024]);
    expect(new Set(widths).size).toBe(widths.length);
  });

  it("accepts only the three known values", () => {
    for (const id of CHAT_WIDTH_ORDER) expect(isChatWidth(id)).toBe(true);
    for (const bad of ["", "Comfortable", "widee", null, undefined, 1024, {}])
      expect(isChatWidth(bad)).toBe(false);
  });
});

describe("migratePersisted carries only the device-local layout fields", () => {
  it("defaults when payload has none of them", () => {
    const migrated = migratePersisted({
      sidebarVisible: false,
      chatWidth: "wide",
      sidebarSort: "created",
    });
    expect(migrated).toEqual({
      sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
      rightPanelVisible: false,
      rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
    });
  });

  it("resolves a null or corrupt payload to the closed workbench default", () => {
    // The workbench is closed by default on a fresh launch, so an unreadable
    // payload must not open it either - an upgrade is not an invitation.
    for (const bad of [null, undefined, "nope", 42]) {
      expect(migratePersisted(bad).rightPanelVisible).toBe(false);
    }
  });

  it("resolves a payload without the visibility field to the closed default", () => {
    // A v2 payload predates the field; the default must match defaultState().
    expect(migratePersisted({ sidebarWidth: 300 }).rightPanelVisible).toBe(false);
  });

  it("preserves valid persisted values", () => {
    const migrated = migratePersisted({
      sidebarWidth: 300,
      rightPanelVisible: false,
      rightPanelWidth: 600,
    });
    expect(migrated.sidebarWidth).toBe(300);
    expect(migrated.rightPanelVisible).toBe(false);
    expect(migrated.rightPanelWidth).toBe(600);
  });

  it("preserves a persisted open workbench", () => {
    expect(migratePersisted({ rightPanelVisible: true }).rightPanelVisible).toBe(true);
  });

  it("clamps invalid widths", () => {
    expect(migratePersisted({ sidebarWidth: 99999 }).sidebarWidth).toBeLessThanOrEqual(480);
    expect(migratePersisted({ sidebarWidth: -1 }).sidebarWidth).toBeGreaterThanOrEqual(180);
    expect(migratePersisted({ rightPanelWidth: 99999 }).rightPanelWidth).toBe(1100);
    expect(migratePersisted({ rightPanelWidth: -1 }).rightPanelWidth).toBe(340);
  });

  it("rejects a non-boolean visibility", () => {
    expect(migratePersisted({ rightPanelVisible: "yes" }).rightPanelVisible).toBe(false);
  });

  it("drops the retired rightPanelTab from a v3 payload (v3 -> v4)", () => {
    // v3 persisted a scaffold tab switcher; v4 owns tabs per scope in
    // rightPanelStore, so the field must not survive the migration.
    const v3 = {
      sidebarWidth: 300,
      rightPanelVisible: true,
      rightPanelTab: "browser",
      rightPanelWidth: 600,
    };
    const migrated = migratePersisted(v3);
    expect(migrated).toEqual({
      sidebarWidth: 300,
      rightPanelVisible: true,
      rightPanelWidth: 600,
    });
    expect("rightPanelTab" in migrated).toBe(false);
  });

  it("survives a corrupt payload", () => {
    for (const bad of [null, undefined, "nope", 42]) {
      expect(migratePersisted(bad).sidebarWidth).toBe(224);
      expect(migratePersisted(bad).rightPanelWidth).toBe(RIGHT_PANEL_DEFAULT_WIDTH);
    }
  });
});

describe("the pre-mount CSS default", () => {
  it("matches the Comfortable width, so first paint equals settled layout", () => {
    const css = readFileSync(path.join(REPO_ROOT, "web/src/styles/globals.css"), "utf8");
    const match = css.match(/--chat-column-width:\s*(\d+)px\s*;/);
    expect(match, "globals.css must declare --chat-column-width").not.toBeNull();
    expect(Number(match![1])).toBe(CHAT_WIDTHS[DEFAULT_CHAT_WIDTH].px);
  });
});
