import { setTimeout as sleep } from "node:timers/promises";
import { test } from "../../../src/fixture.js";

/**
 * Playwright tests as a developer writes them with the fixture of the Vision API, run by Playwright
 * Test from `test/vision/runner.browser.test.ts`: each forgets `close()`, which the fixture calls after
 * the test.
 */
const site = process.env["VISION_SITE_URL"];

test("a forgotten close Delta-QA passes", async ({ page, vision }) => {
  const cart = await vision.open(page, { id: "fixture-passes", name: "Forgotten that passes", commit: "f1x", tag: null, branch: "main", baseBranch: null });
  await page.goto(`${site}/cart`);
  await cart.check("Cart");
});

test("a forgotten close with a difference to judge", async ({ page, vision }) => {
  const cart = await vision.open(page, { id: "fixture-unresolved", name: "Forgotten to judge", commit: "f1x", tag: null, branch: "main", baseBranch: null });
  await page.goto(`${site}/cart`);
  await cart.check("Cart");
});

test("a Vision test closed by the developer is not closed again", async ({ page, vision }) => {
  const cart = await vision.open(page, { id: "fixture-closed", name: "Closed by hand", commit: "f1x", tag: null, branch: "main", baseBranch: null });
  await page.goto(`${site}/cart`);
  await cart.check("Cart");
  await cart.close();
});

/**
 * The body takes most of the test's timeout, then the verdict is RUNNING at the first reading: the
 * close waits one more interval. Failing on UNRESOLVED, not on a timeout, proves the teardown has a time
 * of its own.
 */
test("a forgotten close waited for in the time of the teardown", async ({ page, vision }) => {
  test.setTimeout(5_000);
  const cart = await vision.open(page, { id: "fixture-slow-verdict", name: "Slow verdict", commit: "f1x", tag: null, branch: "main", baseBranch: null });
  await page.goto(`${site}/cart`);
  await cart.check("Cart");
  await sleep(3_500);
});
