/**
 * `@delta-qa/vision/selenium-webdriver` — the Vision API on the WebDriver of a selenium-webdriver test:
 * {@link open} a Vision test on its page, {@link VisionTest.check} each page by its name; the last step
 * of the CI reads what Delta-QA decided. The same core as every adapter: the same files
 * sent for the same page. selenium-webdriver is the test's own, driving Chrome, Chromium or Edge; the
 * test checks from the top document.
 */
import { isSeleniumZone, seleniumDriver, type SeleniumDriver, type SeleniumZone } from "./adapters/selenium-webdriver/driver.js";
import type { CheckSettings as ZonedCheckSettings, OnlyVisionSettings, VisionSettings, ZoneKind } from "./vision/settings.js";
import { heldDriver, openOn, type VisionTest } from "./vision/vision-test.js";

/** The zones of a selenium-webdriver test: a CSS selector, a `By`, or one element. */
const SELENIUM_ZONES: ZoneKind<SeleniumZone> = { is: isSeleniumZone, named: "a CSS selector, a By or a WebElement" };

/**
 * Opens a Vision test on the page of a selenium-webdriver test: one check per size at each `check`, in the environment read
 * in the browser, at density 1, the only one. The commit, the tag, the branch and the base branch are
 * given — `null` for a value that does not exist, but the commit and the branch.
 *
 * @example
 * const vision = await open(driver, { id: "checkout", name: "Checkout", commit: process.env.GITHUB_SHA!, tag: null, branch: process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME!, baseBranch: null });
 * await driver.get("https://shop.example/cart");
 * await vision.check("Cart", { ignore: ["time", "#advert"] });
 *
 * @throws UnsupportedBrowserError when the browser is not Chrome, Chromium or Edge
 */
export function open<S extends VisionSettings>(driver: SeleniumDriver, settings: OnlyVisionSettings<S>): Promise<VisionTest<SeleniumZone>> {
  return openOn(heldDriver(seleniumDriver(driver)), SELENIUM_ZONES, settings);
}

export { VisionTest } from "./vision/vision-test.js";
export type { VisionCheck } from "./vision/vision-test.js";
export type { OnlyVisionSettings, VisionSettings } from "./vision/settings.js";
export type { SeleniumDriver, SeleniumLocator, SeleniumWebElement, SeleniumZone } from "./adapters/selenium-webdriver/driver.js";

/** The settings of a check of a selenium-webdriver test: its zones are selectors, `By` or elements. */
export type CheckSettings = ZonedCheckSettings<SeleniumZone>;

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
