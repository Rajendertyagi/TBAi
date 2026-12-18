/**
 * Browser tool UI: a screenshot renders as a BOUNDED IMAGE through the media
 * route, and a screenshot whose bytes are gone falls back gracefully.
 *
 * The old surface printed the CLI's host path as text. The two claims here are
 * that the path is gone (the `<img>` addresses the opaque id) and that a 404
 * from the media route becomes a status line, not a broken-image icon.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import {
  browserSummary,
  ScreenshotView,
  screenshotUrl,
  type BrowserScreenshot,
} from "@web/tools/browser/ui.tsx";

const SHOT: BrowserScreenshot = { screenshotId: "shot-1", mimeType: "image/png", bytes: 1234 };

interface Mounted {
  root: Root;
  container: HTMLElement;
}

const mounted: Mounted[] = [];

function mount(element: React.ReactElement): Mounted {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => {
      entry.root.unmount();
    });
    entry.container.remove();
  }
});

describe("screenshotUrl", () => {
  it("addresses the opaque id on the media route, URL-encoded", () => {
    expect(screenshotUrl(SHOT)).toBe("/api/workbench/screenshots/shot-1");
    expect(screenshotUrl({ ...SHOT, screenshotId: "a b" })).toBe(
      "/api/workbench/screenshots/a%20b",
    );
  });
});

describe("browserSummary screenshots", () => {
  it("renders a bounded image instead of the path text", () => {
    const html = renderToStaticMarkup(
      browserSummary({
        action: "screenshot",
        ok: true,
        exitCode: 0,
        stdout: "[screenshot]",
        stderr: "",
        screenshot: SHOT,
      }),
    );

    expect(html).toContain('src="/api/workbench/screenshots/shot-1"');
    expect(html).toContain("max-h-96");
    expect(html).toContain("max-w-full");
    // The old contract: no filesystem path is printed anywhere.
    expect(html).not.toMatch(/[A-Za-z]:[\\/]/);
  });

  it("falls back to a status line when the image cannot load", () => {
    const { container } = mount(<ScreenshotView screenshot={SHOT} />);
    const img = container.querySelector("img");
    expect(img).not.toBeNull();

    act(() => {
      img?.dispatchEvent(new Event("error"));
    });

    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("Screenshot expired");
  });

  it("keeps non-screenshot output bounded as before", () => {
    const html = renderToStaticMarkup(
      browserSummary({
        action: "get",
        ok: true,
        exitCode: 0,
        stdout: "page text",
        stderr: "",
      }),
    );
    expect(html).toContain("page text");
    expect(html).not.toContain("<img");
  });
});
