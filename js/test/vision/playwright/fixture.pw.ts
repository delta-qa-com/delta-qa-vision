import { test } from "../../../src/fixture.js";

/**
 * A Playwright test as a developer writes it with the fixture of the Vision API, run by Playwright Test
 * from `test/vision/runner.browser.test.ts`: the fixture opens, the check is sent alone, nothing is closed.
 */
const site = process.env["VISION_SITE_URL"];

test("a Vision test opened by the fixture", async ({ page, vision }) => {
  const cart = await vision.open(page, { id: "fixture-cart", name: "Fixture cart", commit: process.env.CI_COMMIT_SHA!, tag: null, branch: "main", baseBranch: null });
  await page.goto(`${site}/cart`);
  await cart.check("Cart");
});
