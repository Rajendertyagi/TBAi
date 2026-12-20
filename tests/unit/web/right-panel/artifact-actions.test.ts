/**
 * Artifact toolbar actions, pure half (P4b-2): the download name per kind.
 *
 * The window/copy behaviors need a DOM and are covered by
 * `tests/dom/right-panel/artifact-tsx-sandbox.test.tsx`.
 */
import { describe, expect, it } from "bun:test";
import { artifactDownloadFileName } from "@web/features/right-panel/artifact/artifactActions";

describe("artifactDownloadFileName", () => {
  it("keeps each kind's authored extension", () => {
    expect(artifactDownloadFileName("html")).toBe("artifact.html");
    expect(artifactDownloadFileName("svg")).toBe("artifact.svg");
    expect(artifactDownloadFileName("markdown")).toBe("artifact.md");
    expect(artifactDownloadFileName("json")).toBe("artifact.json");
    expect(artifactDownloadFileName("mermaid")).toBe("artifact.mmd");
    expect(artifactDownloadFileName("code")).toBe("artifact.txt");
  });

  it("downloads the JSX dialect as its own source extension", () => {
    expect(artifactDownloadFileName("tsx")).toBe("artifact.tsx");
    expect(artifactDownloadFileName("jsx")).toBe("artifact.jsx");
  });
});
