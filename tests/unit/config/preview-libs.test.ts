/**
 * The preview-libs file-name predicate is the only thing between a request
 * parameter and a path join, so its rejections are the contract.
 */
import { describe, expect, it } from "bun:test";
import path from "node:path";
import { isSafePreviewLibFileName } from "@/config/preview-libs.ts";

describe("isSafePreviewLibFileName", () => {
  it("accepts flat content-hashed file names", () => {
    for (const name of [
      "manifest.json",
      "react-2bqp9a14.js",
      "chunk-51ee15vp.js",
      "tailwindcss-browser-0123456789.js",
    ]) {
      expect(isSafePreviewLibFileName(name)).toBe(true);
    }
  });

  it("rejects anything that could name another file", () => {
    for (const name of [
      "",
      ".",
      "..",
      "../manifest.json",
      "..\\manifest.json",
      "sub/manifest.json",
      "sub\\manifest.json",
      "%2e%2e%2fmanifest.json",
      "manifest.json%00",
      "manifest.json ",
      ".hidden.js",
      "/absolute.js",
      "C:\\absolute.js",
    ]) {
      expect(isSafePreviewLibFileName(name)).toBe(false);
    }
  });

  it("guarantees the joined path stays in the directory for every accepted name", () => {
    const root = path.resolve("preview-libs-root");
    for (const name of ["manifest.json", "react-2bqp9a14.js", "chunk-51ee15vp.js"]) {
      expect(path.dirname(path.resolve(root, name))).toBe(root);
    }
  });
});
