/**
 * `@delta-qa/vision/fixture` — the Playwright fixture of the Vision API: `test` gives `vision`, whose
 * `open` is the Vision API's; every Vision test opened during a Playwright test that the test leaves
 * open is closed after it, in the time of the teardown — not that of the test's body —, and its verdict
 * fails the test as `close()` does.
 *
 * @example
 * import { test } from "@delta-qa/vision/fixture";
 *
 * test("checkout", async ({ page, vision }) => {
 *   const checkout = await vision.open(page, { id: "checkout", name: "Checkout" });
 *   await page.goto("https://shop.example/cart");
 *   await checkout.check("Cart");
 * }); // closed by the fixture: fails on UNRESOLVED, REJECTED or FAILED
 */
import { test as base, type Locator, type Page } from "@playwright/test";
import { allOrThrow } from "./core/all-or-throw.js";
import type { OnlyVisionSettings, VisionSettings } from "./vision/settings.js";
import { open } from "./vision/playwright.js";
import type { VisionTest } from "./vision/vision-test.js";

/** What the fixture `vision` gives a Playwright test. */
export interface VisionFixture {
  /**
   * Opens a Vision test, as {@link open} does, and keeps it until the end of the Playwright test:
   * left open, the fixture closes it then.
   */
  open<S extends VisionSettings>(page: Page, settings: OnlyVisionSettings<S>): Promise<VisionTest<Locator>>;
}

/**
 * The `test` of Playwright Test, with the fixture `vision`.
 *
 * Postcondition of each Playwright test: every Vision test it opened is closed; the Playwright test
 * fails with the error of each close that failed — a `VisionTestFailedError` on UNRESOLVED, REJECTED
 * or FAILED —, an `AggregateError` when several did.
 */
export const test = base.extend<{ vision: VisionFixture }>({
  // Playwright Test reads the fixtures a fixture uses from its first parameter: none here.
  vision: async ({}, use) => {
    const opened: VisionTest<Locator>[] = [];
    await use({
      open: async <S extends VisionSettings>(page: Page, settings: OnlyVisionSettings<S>) => {
        const vision = await open(page, settings);
        opened.push(vision);
        return vision;
      },
    });
    await allOrThrow(
      opened.filter((vision) => !vision.closed).map((vision) => vision.close()),
      (failed) => `${failed} Vision tests left open did not pass`,
    );
  },
});

export { expect } from "@playwright/test";
