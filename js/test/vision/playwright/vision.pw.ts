import { test } from "@playwright/test";
import { open } from "../../../src/index.js";

/**
 * Two Playwright tests as a developer writes them with the Vision API, `close()` in the body, run by
 * Playwright Test from `test/vision/runner.browser.test.ts`, which plays Delta-QA and the site
 * (`VISION_SITE_URL`). Each reads its commit, tag and branches in the variables of GitLab CI, as the
 * README writes it.
 */
const site = process.env["VISION_SITE_URL"];

/** The line of configuration of GitLab CI, as the README gives it. */
const gitlab = {
  commit: process.env.CI_COMMIT_SHA!,
  tag: process.env.CI_COMMIT_TAG || null,
  branch: process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME || process.env.CI_COMMIT_BRANCH || null,
  baseBranch: process.env.CI_MERGE_REQUEST_TARGET_BRANCH_NAME || null,
};

test("a cart Delta-QA passes", async ({ page }) => {
  const vision = await open(page, { id: "cart-passes", name: "Cart that passes", app: "Shop", ...gitlab });
  await page.goto(`${site}/cart`);
  await vision.check("Cart");
  await vision.close();
});

test("a cart with a difference to judge", async ({ page }) => {
  const vision = await open(page, { id: "cart-unresolved", name: "Cart to judge", app: "Shop", ...gitlab });
  await page.goto(`${site}/cart`);
  await vision.check("Cart");
  await vision.close();
});
