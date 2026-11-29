import { existsSync } from "node:fs";
import { chromium, type Browser as PlaywrightBrowser } from "@playwright/test";
import { remote } from "webdriverio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { playwrightDriver } from "../../src/adapters/playwright/driver.js";
import { webdriverioDriver, type WebdriverioBrowser } from "../../src/adapters/webdriverio/driver.js";
import { ZoneNotFoundError } from "../../src/core/errors.js";
import { takePage, type TakenPage } from "../../src/core/launch.js";
import { startSite, type LocalSite } from "../page-server.js";

/**
 * The adapter of WebdriverIO, in a classic WebDriver session: the steps of the Selenium adapter, the
 * browser of WebdriverIO in its shape. The same page, in the same Chrome, taken by Playwright and by
 * WebdriverIO, sends the same files. Google Chrome drives both.
 */
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const withChrome = existsSync(CHROME);

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const png = (name: string) => Buffer.concat([PNG, Buffer.from(name)]);
const NEVER_STORED = { "Cache-Control": "no-store" };
const CHROME_OPTIONS = { binary: CHROME, args: ["--headless=new", "--window-size=1280,720", "--force-device-scale-factor=1"] };

let shop: LocalSite;
let cdn: LocalSite;
let playwright: PlaywrightBrowser;
let browser: WebdriverIO.Browser;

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
  browser = await remote({
    logLevel: "error",
    capabilities: { browserName: "chrome", "goog:chromeOptions": CHROME_OPTIONS, "wdio:enforceWebDriverClassic": true },
  });
}, 180_000);

afterAll(async () => {
  await browser?.deleteSession();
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

describe.runIf(withChrome)("the same page taken by Playwright and by WebdriverIO, in Google Chrome", () => {
  it("sends the same files: the same HTML, the same resources with the same SHA-256 — the frame and the sheets of another origin included", async () => {
    const driven = webdriverioDriver(browser as unknown as WebdriverioBrowser);
    await browser.url(`${shop.url}/shop`);
    await browser.execute(() => {
      (document.getElementById("name") as HTMLInputElement).value = "Ada";
    });
    const context = await playwright.newContext({ viewport: (await driven.viewport()) ?? undefined });
    const page = await context.newPage();
    await page.goto(`${shop.url}/shop`, { waitUntil: "load" });
    await page.evaluate(`document.getElementById("name").value = "Ada"`);

    const fromPlaywright = sent(await takePage(playwrightDriver(page), { ignore: [page.locator("#now")], check: [] }));
    const fromWebdriverio = sent(await takePage(driven, { ignore: ["#now"], check: [] }));

    expect(fromWebdriverio).toEqual(fromPlaywright);
    expect(fromWebdriverio.html).toContain("Ada");
    expect(fromWebdriverio.html).toContain("widget");
    await context.close();
  });

  it("designates a zone by a CSS selector or an element, awaited or not — the selector set of a locator", async () => {
    const driven = webdriverioDriver(browser as unknown as WebdriverioBrowser);
    await browser.url(`${shop.url}/shop`);
    const context = await playwright.newContext({ viewport: (await driven.viewport()) ?? undefined });
    const page = await context.newPage();
    await page.goto(`${shop.url}/shop`, { waitUntil: "load" });

    const located = await takePage(playwrightDriver(page), { ignore: [page.locator("#price")], check: [] });

    for (const zone of ["#price", await browser.$("#price"), browser.$("#price")]) {
      expect((await takePage(driven, { ignore: [zone], check: [] })).zones).toEqual(located.zones);
    }
    await expect(takePage(driven, { ignore: [], check: ["#nothing-here"] })).rejects.toBeInstanceOf(ZoneNotFoundError);
    await context.close();
  });

  it("a session of WebDriver BiDi is refused, naming the capability to give", () => {
    expect(() => webdriverioDriver({ ...(browser as unknown as WebdriverioBrowser), isBidi: true })).toThrow(/wdio:enforceWebDriverClassic/);
  });
});
