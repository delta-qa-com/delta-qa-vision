import type { Environment } from "./contract.js";
import type { PageDriver } from "./driver.js";
import { UnsupportedBrowserError, UnsupportedDensityError } from "./errors.js";
import { capture, type PageEnvironment } from "./page-script.js";
import { topOf } from "./snapshot.js";

/** The one screen density Delta-QA takes the pages at. */
export const DENSITY = 1;

/**
 * The environment of the checks of a test, read in the browser of the test: the size the page lays out
 * at, the language, the time zone and the theme the page is told. Delta-QA shows the pages in it, at
 * density {@link DENSITY}, the one it admits.
 *
 * Postcondition: every field of {@link Environment} given; the browser is Chromium, the one the page is taken in.
 *
 * @throws UnsupportedBrowserError when the browser of the test is not Chrome, Chromium or Edge
 * @throws UnsupportedDensityError when the screen density of the browser is not {@link DENSITY}
 * @throws Error when the browser gives no size, language or time zone
 */
export async function readEnvironment(driver: PageDriver): Promise<Environment> {
  await requireChromium(driver);
  const read = await environmentOf(driver);
  refuseOtherDensity(read.devicePixelRatio);
  if (!(read.width > 0) || !(read.height > 0) || !read.language || !read.timezone) {
    throw new Error(
      `The browser of the test gives no environment to send a check in: width ${read.width}, height ${read.height}, ` +
        `language "${read.language}", time zone "${read.timezone}"`,
    );
  }
  return {
    browser: "CHROMIUM",
    width: read.width,
    height: read.height,
    language: read.language,
    timezone: read.timezone,
    colorScheme: read.dark ? "DARK" : "LIGHT",
  };
}

/**
 * Refuses a page whose browser is not of Chromium's family, or whose screen density is not
 * {@link DENSITY}: what a check verifies before it takes the page, the density of a browser being able
 * to change after the test opened.
 *
 * @throws UnsupportedBrowserError naming the browser of the test
 * @throws UnsupportedDensityError naming the density read
 */
export async function requireDensity(driver: PageDriver): Promise<void> {
  await requireChromium(driver);
  refuseOtherDensity((await environmentOf(driver)).devicePixelRatio);
}

/** @throws UnsupportedBrowserError when the browser of the test is not Chrome, Chromium or Edge */
async function requireChromium(driver: PageDriver): Promise<void> {
  const browser = await driver.browser();
  if (!browser.chromium) {
    throw new UnsupportedBrowserError(browser.name);
  }
}

async function environmentOf(driver: PageDriver): Promise<PageEnvironment> {
  return driver.evaluate<PageEnvironment>(topOf(await driver.documents()), capture("environment"), []);
}

function refuseOtherDensity(devicePixelRatio: number): void {
  if (devicePixelRatio !== DENSITY) {
    throw new UnsupportedDensityError(devicePixelRatio);
  }
}
