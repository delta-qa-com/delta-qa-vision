/**
 * `@delta-qa/vision/testcafe` — the Vision API in a TestCafe test: {@link open} a Vision test on the page
 * of the test (`t`), {@link VisionTest.check} each page by its name; the last step of the CI reads what
 * Delta-QA decided. The same core as every adapter: the same files sent for the same page. TestCafe in
 * native automation (its default), in Chrome, Chromium or Edge; `puppeteer-core` beside it.
 *
 * @example
 * test("Cart", async (t) => {
 *   const vision = await open(t, { id: "cart", name: "Cart", commit: process.env.GITHUB_SHA!, tag: null, branch: process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME!, baseBranch: null });
 *   await vision.check("Cart", { ignore: ["time"] });
 * });
 */
import { withCleanup } from "./core/cleanup.js";
import { connectTestCafe, type TestCafeController } from "./adapters/testcafe/driver.js";
import type { CheckSettings as ZonedCheckSettings, OnlyVisionSettings, VisionSettings, ZoneKind } from "./vision/settings.js";
import { openOn, type PageAccess, type VisionTest } from "./vision/vision-test.js";

/** The zones of a TestCafe test: CSS selectors of the page. */
const TESTCAFE_ZONES: ZoneKind<string> = { is: (value: unknown): value is string => typeof value === "string" && value !== "", named: "a CSS selector" };

/**
 * Opens a Vision test on the page of a TestCafe test: one check per size at each `check`, in the
 * environment read in the browser, at density 1, the only one. The browser is reached for the open and
 * for each check, and let go after each: nothing stays connected between two checks.
 *
 * @throws UnsupportedBrowserError when the browser of the test is not Chrome, Chromium or Edge
 */
export async function open<S extends VisionSettings>(t: TestCafeController, settings: OnlyVisionSettings<S>): Promise<VisionTest<string>> {
  const access: PageAccess = async (work) => {
    const page = await connectTestCafe(t);
    return withCleanup(() => work(page.driver), () => page.disconnect());
  };
  return openOn(access, TESTCAFE_ZONES, settings);
}

/** The settings of a check of a TestCafe test: its zones are CSS selectors. */
export type CheckSettings = ZonedCheckSettings<string>;

export { VisionTest } from "./vision/vision-test.js";
export type { VisionCheck } from "./vision/vision-test.js";
export type { OnlyVisionSettings, VisionSettings } from "./vision/settings.js";
export type { TestCafeController } from "./adapters/testcafe/driver.js";
export {
  DeltaQaApiError,
  DeltaQaConfigurationError,
  DeltaQaUnreachableError,
  PageNavigatedError,
  ResourceTooLargeError,
  ResourceUnreadableError,
  UnsupportedBrowserError,
  UnsupportedDensityError,
  ZoneNotFoundError,
} from "./core/errors.js";
