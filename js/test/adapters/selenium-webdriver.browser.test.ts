import { existsSync } from "node:fs";
import { chromium, type Browser as PlaywrightBrowser } from "@playwright/test";
import { Builder, By, type WebDriver } from "selenium-webdriver";
import chrome from "selenium-webdriver/chrome.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { playwrightDriver } from "../../src/adapters/playwright/driver.js";
import { seleniumDriver, type SeleniumDriver } from "../../src/adapters/selenium-webdriver/driver.js";
import { ZoneNotFoundError } from "../../src/core/errors.js";
import { takePage, type TakenPage } from "../../src/core/launch.js";
import { startSite, type LocalSite } from "../page-server.js";

/**
 * The adapter of selenium-webdriver — the model of every Selenium SDK (Java, Python, .NET, PHP, Ruby):
 * WebDriver evaluates one document at a time, frame by frame, and reaches Chromium's protocol through
 * ChromeDriver. The same page, in the same Chrome, taken by Playwright and by Selenium, sends the same
 * files. Google Chrome drives both: ChromeDriver comes from Selenium Manager.
 */
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const withChrome = existsSync(CHROME) || process.platform === "linux";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const png = (name: string) => Buffer.concat([PNG, Buffer.from(name)]);
const NEVER_STORED = { "Cache-Control": "no-store" };

let shop: LocalSite;
let cdn: LocalSite;
let playwright: PlaywrightBrowser;
let driver: WebDriver;

beforeAll(async () => {
  shop = await startSite();
  cdn = await startSite();
  shop.pages.set(
    "/shop",
    `<!doctype html><html><head><title>Shop</title><link rel="stylesheet" href="/main.css"><link rel="stylesheet" href="${cdn.url}/theme.css"></head>
      <body><img id="logo" src="/logo.png"><input id="name" value=""><p id="price">42 €</p><time id="now">12:00</time>
      <iframe src="${cdn.url}/widget" width="100" height="40"></iframe></body></html>`,
  );
  shop.files.set("/main.css", { type: "text/css", body: ".a { background: url(/bg.png) }", headers: NEVER_STORED });
  shop.files.set("/logo.png", { type: "image/png", body: png("logo"), headers: NEVER_STORED });
  shop.files.set("/bg.png", { type: "image/png", body: png("bg"), headers: NEVER_STORED });
  cdn.files.set("/theme.css", { type: "text/css", body: '@import "more.css"; .t { background: url(t.png) }', headers: NEVER_STORED });
  cdn.files.set("/more.css", { type: "text/css", body: ".m { color: red }", headers: NEVER_STORED });
  cdn.files.set("/t.png", { type: "image/png", body: png("t"), headers: NEVER_STORED });
  cdn.files.set("/w.png", { type: "image/png", body: png("w"), headers: NEVER_STORED });
  cdn.pages.set("/widget", '<!doctype html><html><body><img src="/w.png"><b>widget</b></body></html>');
  if (!withChrome) {
    return;
  }
  playwright = await chromium.launch({ channel: "chrome" });
  driver = await new Builder()
    .forBrowser("chrome")
    .setChromeOptions(new chrome.Options().addArguments("--headless=new", "--window-size=1280,720", "--force-device-scale-factor=1") as chrome.Options)
    .build();
}, 120_000);

afterAll(async () => {
  await driver?.quit();
  await playwright?.close();
  await shop?.close();
  await cdn?.close();
});

function sent(taken: TakenPage) {
  return {
    html: taken.snapshot.html,
    title: taken.snapshot.title,
    resources: taken.read.resources.map(({ url, status, contentType, sha256 }) => ({ url, status, contentType, sha256 })).sort((a, b) => a.url.localeCompare(b.url)),
    unreachable: taken.read.unreachable,
  };
}

describe.runIf(withChrome)("the same page taken by Playwright and by selenium-webdriver, in Google Chrome", () => {
  it("sends the same files: the same HTML, the same resources with the same SHA-256 — the frame and the sheets of another origin included", async () => {
    const driven = seleniumDriver(driver as unknown as SeleniumDriver);
    await driver.get(`${shop.url}/shop`);
    await driver.executeScript(`document.getElementById("name").value = "Ada"`);
    const viewport = (await driven.viewport()) ?? { width: 0, height: 0 };
    const context = await playwright.newContext({ viewport });
    const page = await context.newPage();
    await page.goto(`${shop.url}/shop`, { waitUntil: "load" });
    await page.evaluate(`document.getElementById("name").value = "Ada"`);

    const fromPlaywright = sent(await takePage(playwrightDriver(page), { ignore: [page.locator("#now")], check: [] }));
    const fromSelenium = sent(await takePage(driven, { ignore: ["#now"], check: [] }));

    expect(fromSelenium).toEqual(fromPlaywright);
    expect(fromSelenium.resources.map(({ url }) => url)).toEqual(
      [`${shop.url}/main.css`, `${shop.url}/logo.png`, `${shop.url}/bg.png`, `${cdn.url}/theme.css`, `${cdn.url}/more.css`, `${cdn.url}/t.png`, `${cdn.url}/w.png`].sort(),
    );
    expect(fromSelenium.html).toContain("Ada");
    expect(fromSelenium.html).toContain("widget");
    // ChromeDriver's mark on a frame tag it switched into never stays in the live page.
    expect(await driver.executeScript("return document.querySelector('[cd_frame_id_]') === null")).toBe(true);
    await context.close();
  });

  it("designates a zone by a CSS selector, a By or a WebElement — the selector set of a locator", async () => {
    const driven = seleniumDriver(driver as unknown as SeleniumDriver);
    await driver.get(`${shop.url}/shop`);
    const context = await playwright.newContext({ viewport: (await driven.viewport()) ?? undefined });
    const page = await context.newPage();
    await page.goto(`${shop.url}/shop`, { waitUntil: "load" });

    const located = await takePage(playwrightDriver(page), { ignore: [page.locator("#price")], check: [] });

    for (const zone of ["#price", By.css("#price"), await driver.findElement(By.id("price"))]) {
      expect((await takePage(driven, { ignore: [zone], check: [] })).zones).toEqual(located.zones);
    }
    await expect(takePage(driven, { ignore: [], check: ["#nothing-here"] })).rejects.toBeInstanceOf(ZoneNotFoundError);
    await context.close();
  });

  it("refuses a check from inside a frame: the test checks from the top document", async () => {
    const driven = seleniumDriver(driver as unknown as SeleniumDriver);
    await driver.get(`${shop.url}/shop`);
    await driver.switchTo().frame(0);
    try {
      await expect(takePage(driven)).rejects.toThrow(/check from the top document/);
    } finally {
      await driver.switchTo().defaultContent();
    }
  });

  it("resizes the page itself, by the emulation of Chromium, then gives it back its own size", async () => {
    const driven = seleniumDriver(driver as unknown as SeleniumDriver);
    await driver.get(`${shop.url}/shop`);
    const before = await driven.viewport();

    await driven.resize({ width: 390, height: 844 });
    expect(await driven.viewport()).toEqual({ width: 390, height: 844 });
    await driven.resize(before as { width: number; height: number });

    expect(await driven.viewport()).toEqual(before);
  });
});
