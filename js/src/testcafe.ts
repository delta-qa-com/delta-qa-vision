/**
 * `@delta-qa/vision/testcafe` — the Vision API in a TestCafe test: {@link open} a Vision test on the page
 * of the test (`t`), {@link VisionTest.check} each page by its name, {@link VisionTest.close} to read what
 * Delta-QA decided. The same core as every adapter: the same files sent for the same page. TestCafe in
 * native automation (its default), in Chrome, Chromium or Edge; `puppeteer-core` beside it.
 *
 * @example
 * test("Cart", async (t) => {
 *   const vision = await open(t, { id: "cart", name: "Cart", commit: process.env.GITHUB_SHA!, tag: null, branch: process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME!, baseBranch: null });
 *   await vision.check("Cart", { ignore: ["time"] });
 *   await vision.close(); // throws when a difference awaits a judgment
 * });
 */
import { afterFailure } from "./core/cleanup.js";
import { connectTestCafe, type TestCafeController } from "./adapters/testcafe/driver.js";
import type { CheckSettings as ZonedCheckSettings, OnlyVisionSettings, VisionSettings, ZoneKind } from "./vision/settings.js";
import { openOn, type VisionTest } from "./vision/vision-test.js";

/** The zones of a TestCafe test: CSS selectors of the page. */
const TESTCAFE_ZONES: ZoneKind<string> = { is: (value: unknown): value is string => typeof value === "string" && value !== "", named: "a CSS selector" };

/**
 * Opens a Vision test on the page of a TestCafe test: one launch per size, in the environment read in
 * the browser, at density 1, the only one. Its connection to the browser is let go when it closes.
 *
 * @throws UnsupportedBrowserError when the browser of the test is not Chrome, Chromium or Edge — no launch is opened
 */
export async function open<S extends VisionSettings>(t: TestCafeController, settings: OnlyVisionSettings<S>): Promise<VisionTest<string>> {
  const page = await connectTestCafe(t);
  try {
    return await openOn(page.driver, TESTCAFE_ZONES, settings, () => page.disconnect());
  } catch (error) {
    throw await afterFailure(error, () => page.disconnect());
  }
}

/** The settings of a check of a TestCafe test: its zones are CSS selectors. */
export type CheckSettings = ZonedCheckSettings<string>;

export { VisionTest } from "./vision/vision-test.js";
export type { VisionCheck, VisionResults } from "./vision/vision-test.js";
export type { OnlyVisionSettings, VisionSettings } from "./vision/settings.js";
export type { TestCafeController } from "./adapters/testcafe/driver.js";
export { DuplicateCheckNameError, VisionTestFailedError } from "./vision/errors.js";
export {
  DeltaQaApiError,
  DeltaQaConfigurationError,
  DeltaQaUnreachableError,
  LaunchResultTimeoutError,
  LaunchResultUnreadableError,
  PageNavigatedError,
  ResourceTooLargeError,
  ResourceUnreadableError,
  UnsupportedBrowserError,
  UnsupportedDensityError,
  ZoneNotFoundError,
} from "./core/errors.js";
