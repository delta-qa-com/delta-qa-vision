import { playwrightDriver } from "../../src/adapters/playwright/driver.js";
import { chromium, firefox, type Browser, type BrowserContextOptions } from "@playwright/test";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Environment } from "../../src/core/contract.js";
import { readEnvironment } from "../../src/core/environment.js";
import { VisionGate } from "../../src/core/gate.js";
import { UnsupportedBrowserError, UnsupportedDensityError } from "../../src/core/errors.js";
import { sendCheck, takePage, type TakenPage } from "../../src/core/check.js";
import { routes, startGate, type LocalGate } from "../gate-server.js";
import { startSite, type LocalSite } from "../page-server.js";

/** The environment of the checks is read in the browser of the test: a real Chromium, as each test sets it, at density 1 only. */
let browser: Browser;
let site: LocalSite;
let gate: LocalGate | undefined;

beforeAll(async () => {
  browser = await chromium.launch();
  site = await startSite();
  site.pages.set("/", "<!doctype html><html><body>Shop</body></html>");
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await site?.close();
});

afterEach(async () => {
  await gate?.close();
  gate = undefined;
});

async function environmentOf(options: BrowserContextOptions): Promise<Environment> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.goto(`${site.url}/`);
  try {
    return await readEnvironment(playwrightDriver(page));
  } finally {
    await context.close();
  }
}

describe("the environment of the checks", () => {
  it.each<[BrowserContextOptions, Environment]>([
    [
      { viewport: { width: 1024, height: 700 }, locale: "fr-FR", timezoneId: "Europe/Paris", colorScheme: "dark", deviceScaleFactor: 1 },
      { browser: "CHROMIUM", width: 1024, height: 700, language: "fr-FR", timezone: "Europe/Paris", colorScheme: "DARK" },
    ],
    [
      { viewport: { width: 390, height: 844 }, locale: "en-US", timezoneId: "America/New_York", colorScheme: "light" },
      { browser: "CHROMIUM", width: 390, height: 844, language: "en-US", timezone: "America/New_York", colorScheme: "LIGHT" },
    ],
  ])("carries the size of the page, and the language, the time zone and the theme the browser says (%o)", async (options, expected) => {
    expect(await environmentOf(options)).toEqual(expected);
  });

  it.each([2, 1.25])("refuses a browser at density %s: UnsupportedDensityError names it and says how to set 1", async (density) => {
    const refused = await environmentOf({ viewport: { width: 800, height: 600 }, deviceScaleFactor: density }).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(refused).toBeInstanceOf(UnsupportedDensityError);
    expect(refused).toMatchObject({ name: "UnsupportedDensityError", devicePixelRatio: density });
    expect((refused as Error).message).toContain(`density of ${density}`);
    expect((refused as Error).message).toContain("deviceScaleFactor: 1");
  });

  it("a page taken at another density than 1 is refused before anything is read", async () => {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 2 });
    try {
      const page = await context.newPage();
      await page.goto(`${site.url}/`);

      await expect(takePage(playwrightDriver(page))).rejects.toBeInstanceOf(UnsupportedDensityError);
    } finally {
      await context.close();
    }
  });

  it("is what POST /checks receives: no density, the server's own", async () => {
    gate = await startGate(
      routes({ "POST /api/vision/v1/checks": () => ({ status: 201, body: { checkId: "chk-1", isNew: true, comparisonUrl: "https://app.delta-qa.example/comparisons/chk-1" } }) }),
    );
    const environment = await environmentOf({ viewport: { width: 800, height: 600 }, locale: "de-DE", timezoneId: "Asia/Tokyo", colorScheme: "dark" });
    const taken: TakenPage = { snapshot: { url: "https://shop.example/", title: "", html: "<html></html>", engineStyles: "", unreadableCanvases: [] }, read: { resources: [], unreachable: [] } };

    await sendCheck(
      VisionGate.fromEnvironment({ DELTAQA_API_KEY: "dqa_test", DELTAQA_SERVER_URL: gate.url }),
      { testKey: "checkout", testName: "Checkout", commit: "a1b2c3d", branch: "main", environment },
      taken,
      "Cart",
    );

    expect((gate.received[0]?.body as { environment: Environment }).environment).toEqual({
      browser: "CHROMIUM",
      width: 800,
      height: 600,
      language: "de-DE",
      timezone: "Asia/Tokyo",
      colorScheme: "DARK",
    });
  });
});

describe("a browser that is not of Chromium's family", () => {
  it("a test under Firefox is refused before anything is read: run it under Chrome", async () => {
    const other = await firefox.launch();
    try {
      const page = await other.newPage();
      await page.goto(`${site.url}/`);

      const refusal = await readEnvironment(playwrightDriver(page)).catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(UnsupportedBrowserError);
      expect((refusal as UnsupportedBrowserError).code).toBe("DELTAQA_UNSUPPORTED_BROWSER");
      expect((refusal as Error).message).toMatch(/This test runs in firefox [\d.]+: run it under Chrome/);
    } finally {
      await other.close();
    }
  });
});
