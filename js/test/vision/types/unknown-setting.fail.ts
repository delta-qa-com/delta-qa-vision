/**
 * Must NOT compile: each line marked `// error: <what>` holds a setting the Vision API does
 * not know — `open`'s or a check's —, a required setting left out or `undefined` (the commit, the tag,
 * the branch, the base branch: `null` says a value does not exist, but for the commit and the branch), or a check
 * without its name. `test/vision/types.unit.test.ts` compiles this file and expects
 * an error on each marked line, and none elsewhere; `tsconfig.check.json` leaves it out.
 */
import type { Page } from "@playwright/test";
import { open } from "../../../src/index.js";

/** What every open gives: the commit, the branch, and `null` where a value does not exist. */
const RUN = { commit: "a1b2c3d", tag: null, branch: "main", baseBranch: null } as const;

export async function settingsTheVisionApiDoesNotKnow(page: Page): Promise<void> {
  await open(page, { ...RUN, id: "checkout", name: "Checkout", matchLevel: "Layout" }); // error: matchLevel

  await open(page, { ...RUN, id: "checkout", name: "Checkout", saveNewTests: false }); // error: saveNewTests

  const held = { ...RUN, id: "checkout", name: "Checkout", baselineEnvName: "desktop" };
  await open(page, held); // error: held

  await open(page, { ...RUN, name: "Checkout" }); // error: id

  await open(page, { id: "checkout", name: "Checkout", tag: null, branch: "main", baseBranch: null }); // error: commit

  await open(page, { id: "checkout", name: "Checkout", commit: null, tag: null, branch: "main", baseBranch: null }); // error: commitNull

  await open(page, { id: "checkout", name: "Checkout", commit: process.env.GITHUB_SHA, tag: null, branch: "main", baseBranch: null }); // error: commitUndefined

  await open(page, { id: "checkout", name: "Checkout", commit: "a1b2c3d", branch: "main", baseBranch: null }); // error: tag

  await open(page, { id: "checkout", name: "Checkout", commit: "a1b2c3d", tag: process.env.CI_COMMIT_TAG, branch: "main", baseBranch: null }); // error: tagUndefined

  await open(page, { id: "checkout", name: "Checkout", commit: "a1b2c3d", tag: null, baseBranch: null }); // error: branch

  await open(page, { id: "checkout", name: "Checkout", commit: "a1b2c3d", tag: null, branch: null, baseBranch: null }); // error: branchNull

  await open(page, { id: "checkout", name: "Checkout", commit: "a1b2c3d", tag: null, branch: process.env.GITHUB_HEAD_REF, baseBranch: null }); // error: branchUndefined

  await open(page, { id: "checkout", name: "Checkout", commit: "a1b2c3d", tag: null, branch: "main" }); // error: baseBranch

  await open(page, { id: "checkout", name: "Checkout", commit: "a1b2c3d", tag: process.env.CI_COMMIT_TAG ?? null, branch: "main", baseBranch: null });

  const vision = await open(page, {
    id: "checkout",
    name: "Checkout",
    app: "Shop",
    commit: "a1b2c3d",
    tag: "v2.3",
    branch: "feature/cart",
    baseBranch: "main",
    sizes: [{ width: 1280, height: 720 }],
  });
  await vision.check(); // error: check
  await vision.check("Cart");

  await vision.check("Cart", { ignoreRegions: [page.locator("time")] }); // error: ignoreRegions

  await vision.check("Cart", { region: "#basket" }); // error: region

  await vision.check("Cart", { ignore: [page.locator("time")], region: page.locator("#basket") });
}
