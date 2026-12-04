/**
 * `@delta-qa/vision/webdriverio` — the Vision API on the browser of a WebdriverIO test: {@link open} a
 * Vision test on its page, {@link VisionTest.check} each page by its name, {@link VisionTest.close} to
 * read what Delta-QA decided. The same core as every adapter: the same files sent for the same page.
 * WebdriverIO is the test's own, driving Chrome, Chromium or Edge in a classic WebDriver session
 * (`'wdio:enforceWebDriverClassic': true`); the test checks from the top document.
 */
import { isWebdriverioZone, webdriverioDriver, type WebdriverioBrowser, type WebdriverioZone } from "./adapters/webdriverio/driver.js";
import type { CheckSettings as ZonedCheckSettings, OnlyVisionSettings, VisionSettings, ZoneKind } from "./vision/settings.js";
import { openOn, type VisionTest } from "./vision/vision-test.js";

/** The zones of a WebdriverIO test: a CSS selector, or an element. */
const WEBDRIVERIO_ZONES: ZoneKind<WebdriverioZone> = { is: isWebdriverioZone, named: "a CSS selector or a WebdriverIO element" };

/**
 * Opens a Vision test on the page of a WebdriverIO test: one launch per size, in the environment read
 * in the browser, at density 1, the only one. The commit, the tag, the branch and the base branch are
 * given — `null` for a value that does not exist, but the commit and the branch.
 *
 * @example
 * const vision = await open(browser, { id: "checkout", name: "Checkout", commit: process.env.GITHUB_SHA!, tag: null, branch: process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME!, baseBranch: null });
 * await browser.url("https://shop.example/cart");
 * await vision.check("Cart", { ignore: ["time", "#advert"] });
 * await vision.close(); // throws when a difference awaits a judgment
 *
 * @throws UnsupportedBrowserError when the browser is not Chrome, Chromium or Edge — no launch is opened
 */
export function open<S extends VisionSettings>(browser: WebdriverioBrowser, settings: OnlyVisionSettings<S>): Promise<VisionTest<WebdriverioZone>> {
  return openOn(webdriverioDriver(browser), WEBDRIVERIO_ZONES, settings);
}

export { VisionTest } from "./vision/vision-test.js";
export type { VisionCheck, VisionResults } from "./vision/vision-test.js";
export type { OnlyVisionSettings, VisionSettings } from "./vision/settings.js";
export type { WebdriverioBrowser, WebdriverioElement, WebdriverioZone } from "./adapters/webdriverio/driver.js";

/** The settings of a check of a WebdriverIO test: its zones are selectors or elements. */
export type CheckSettings = ZonedCheckSettings<WebdriverioZone>;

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
