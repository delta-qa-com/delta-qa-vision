import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The SDK takes a page with the capture script of Delta-QA (../capture/), the one every Vision SDK
 * carries: the build copies it (scripts/copy-page-scripts.mjs), and the SDK has no page rule of its own.
 */
const capture = new URL("../../../capture/", import.meta.url);
const generated = new URL("../../src/core/generated/", import.meta.url);

describe("the capture script of the SDK", () => {
  it("is a copy of ../capture/delta-qa-capture.js — none missing, none behind", async () => {
    const copy = new URL("delta-qa-capture.ts", generated);
    expect(existsSync(copy), `${copy.pathname}: run npm run page-scripts`).toBe(true);

    const copied = ((await import(copy.href)) as { CAPTURE_SCRIPT: string }).CAPTURE_SCRIPT;

    expect(copied === readFileSync(new URL("delta-qa-capture.js", capture), "utf8"), "the copy differs: run npm run page-scripts").toBe(true);
  });

  it("carries the license of each dependency the script bundles, in a comment the build keeps (/*!)", () => {
    const script = readFileSync(new URL("delta-qa-capture.js", capture), "utf8");

    expect(script.match(/^\/\*! \S+ \S+ \((MIT|BSD-[23]-Clause|Apache-2\.0|ISC)\) — bundled in the Delta-QA capture script\./gm)?.length).toBeGreaterThan(0);
  });

  it("carries a copy of the protocol of the script — the values the script and the SDK pass each other, described once", () => {
    const copy = readFileSync(new URL("delta-qa-capture-protocol.ts", generated), "utf8");

    expect(copy.endsWith(readFileSync(new URL("delta-qa-capture-protocol.d.ts", capture), "utf8")), "the copy differs: run npm run page-scripts").toBe(true);
  });
});
