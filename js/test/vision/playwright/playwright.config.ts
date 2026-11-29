import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

/**
 * The Playwright Test run of `test/vision/runner.browser.test.ts`: the specs of this folder, in one
 * worker, their output out of the package.
 */
export default defineConfig({
  testDir: ".",
  testMatch: "*.pw.ts",
  workers: 1,
  retries: 0,
  outputDir: join(tmpdir(), "delta-qa-vision-runner"),
  use: { viewport: { width: 1280, height: 720 } },
});
