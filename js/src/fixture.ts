/**
 * `@delta-qa/vision/fixture` — the Playwright fixture of the Vision API: `test` gives `vision`, whose
 * `open` is the Vision API's. Each check is sent alone and compared by Delta-QA in the background;
 * nothing is closed after the test — the last step of the CI reads the result of its commit
 * (`npx @delta-qa/vision wait --commit <sha>`).
 *
 * @example
 * import { test } from "@delta-qa/vision/fixture";
 *
 * test("checkout", async ({ page, vision }) => {
 *   const checkout = await vision.open(page, { id: "checkout", name: "Checkout", … });
 *   await page.goto("https://shop.example/cart");
 *   await checkout.check("Cart");
 * });
 */
import { test as base, type Locator, type Page } from "@playwright/test";
import type { OnlyVisionSettings, VisionSettings } from "./vision/settings.js";
import { open } from "./vision/playwright.js";
import type { VisionTest } from "./vision/vision-test.js";

/** What the fixture `vision` gives a Playwright test. */
export interface VisionFixture {
  /** Opens a Vision test, as {@link open} does. */
  open<S extends VisionSettings>(page: Page, settings: OnlyVisionSettings<S>): Promise<VisionTest<Locator>>;
}

/** The `test` of Playwright Test, with the fixture `vision`. */
export const test = base.extend<{ vision: VisionFixture }>({
  // Playwright Test reads the fixtures a fixture uses from its first parameter: none here.
  vision: async ({}, use) => {
    await use({ open: <S extends VisionSettings>(page: Page, settings: OnlyVisionSettings<S>) => open(page, settings) });
  },
});

export { expect } from "@playwright/test";
