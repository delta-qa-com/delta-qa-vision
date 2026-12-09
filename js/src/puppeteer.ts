/**
 * `@delta-qa/vision/puppeteer` — the Vision API on the page of a Puppeteer script: {@link open} a Vision
 * test on the page, {@link VisionTest.check} each page by its name; the last step of the CI reads what
 * Delta-QA decided. The same core as every adapter: the same files sent for the same page. Puppeteer is
 * the test's own (`puppeteer` or `puppeteer-core`), in Chrome, Chromium or Edge.
 */
import { isPuppeteerZone, puppeteerDriver, type PuppeteerPage, type PuppeteerZone } from "./adapters/puppeteer/driver.js";
import type { CheckSettings as ZonedCheckSettings, OnlyVisionSettings, VisionSettings, ZoneKind } from "./vision/settings.js";
import { heldDriver, openOn, type VisionTest } from "./vision/vision-test.js";

/** The zones of a Puppeteer script: a CSS selector of the page, or the handle of one element. */
const PUPPETEER_ZONES: ZoneKind<PuppeteerZone> = { is: isPuppeteerZone, named: "a CSS selector or an element handle of Puppeteer" };

/**
 * Opens a Vision test on the page of a Puppeteer script: one check per size at each `check`, in the environment read
 * in the browser, at density 1, the only one. The commit, the tag, the branch and the base branch are
 * given — `null` for a value that does not exist, but the commit and the branch.
 *
 * @example
 * const vision = await open(page, { id: "checkout", name: "Checkout", commit: process.env.GITHUB_SHA!, tag: null, branch: process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME!, baseBranch: null });
 * await page.goto("https://shop.example/cart");
 * await vision.check("Cart", { ignore: ["time", "#advert"] });
 *
 * @throws UnsupportedBrowserError when the browser is not Chrome, Chromium or Edge
 */
export function open<S extends VisionSettings>(page: PuppeteerPage, settings: OnlyVisionSettings<S>): Promise<VisionTest<PuppeteerZone>> {
  return openOn(heldDriver(puppeteerDriver(page)), PUPPETEER_ZONES, settings);
}

export { VisionTest } from "./vision/vision-test.js";
export type { VisionCheck } from "./vision/vision-test.js";
export type { OnlyVisionSettings, VisionSettings } from "./vision/settings.js";
export type { PuppeteerElementHandle, PuppeteerPage, PuppeteerZone } from "./adapters/puppeteer/driver.js";

/** The settings of a check of a Puppeteer script: its zones are selectors or element handles. */
export type CheckSettings = ZonedCheckSettings<PuppeteerZone>;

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
