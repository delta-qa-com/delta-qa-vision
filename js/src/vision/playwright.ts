import type { Locator, Page } from "@playwright/test";
import { playwrightDriver } from "../adapters/playwright/driver.js";
import type { CheckSettings as ZonedCheckSettings, OnlyCheckSettings as OnlyZonedCheckSettings, OnlyVisionSettings, VisionSettings, ZoneKind } from "./settings.js";
import { openOn, type VisionTest } from "./vision-test.js";

/** The settings of a check of a Playwright test: its zones are locators. */
export type CheckSettings = ZonedCheckSettings<Locator>;

/** The settings `S` given to a check of a Playwright test, when each is one of {@link CheckSettings}. */
export type OnlyCheckSettings<S> = OnlyZonedCheckSettings<S, Locator>;

/** The zones of a Playwright test: its locators. */
export const PLAYWRIGHT_ZONES: ZoneKind<Locator> = {
  is: (value: unknown): value is Locator => typeof value === "object" && value !== null && typeof (value as Locator).evaluateAll === "function",
  named: "a Playwright locator",
};

/**
 * Opens a Vision test on the page of a Playwright test: one launch per size (one at the page's size
 * without `sizes`), in the environment read in the browser — language, time zone, theme —, at
 * density 1, the only one. The key is read in `DELTAQA_API_KEY`; the server in
 * `DELTAQA_SERVER_URL`.
 *
 * Opening before or after `page.goto` changes nothing: each check reads the page as it is then.
 * The commit, the tag, the branch and the base branch are given, each read by the test in the variables
 * of its CI — `null` for a value that does not exist, but the commit and the branch: the SDK guesses
 * nothing.
 *
 * @example
 * const vision = await open(page, {
 *   id: "checkout", name: "Checkout", app: "Shop",
 *   commit: process.env.GITHUB_SHA!, tag: null, branch: process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME!, baseBranch: process.env.GITHUB_BASE_REF || null,
 * });
 * await page.goto("https://shop.example/cart");
 * await vision.check("Cart");
 * await vision.close(); // fails the test when a difference awaits a judgment
 *
 * @param page the page of the test, which every check takes
 * @param settings the settings of the test — only those of {@link VisionSettings} exist
 * @throws DeltaQaConfigurationError naming the variable to set
 * @throws TypeError naming an unknown or invalid setting; RangeError for an invalid size
 * @throws UnsupportedDensityError when the browser of the test is not at density 1 — no launch is opened
 * @throws DeltaQaApiError when Delta-QA refuses a launch, naming the cause and the ticket
 */
export async function open<S extends VisionSettings>(page: Page, settings: OnlyVisionSettings<S>): Promise<VisionTest<Locator>> {
  return openOn(playwrightDriver(page), PLAYWRIGHT_ZONES, settings);
}

