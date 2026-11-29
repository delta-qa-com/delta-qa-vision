import { chromium, type Browser as PlaywrightBrowser } from "@playwright/test";
import puppeteer, { type Browser as PuppeteerBrowser } from "puppeteer-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { playwrightDriver } from "../../src/adapters/playwright/driver.js";
import { puppeteerDriver } from "../../src/adapters/puppeteer/driver.js";
import { ZoneNotFoundError } from "../../src/core/errors.js";
import { takePage, type TakenPage } from "../../src/core/launch.js";
import type { PageDriver } from "../../src/core/driver.js";
import { startSite, type LocalSite } from "../page-server.js";

/**
 * The adapter of Puppeteer: the same page, in the same Chromium, taken by Playwright and by Puppeteer,
 * sends the same files — the proof, adapter by adapter, that the core decides and the adapter carries.
 */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const png = (name: string) => Buffer.concat([PNG, Buffer.from(name)]);
const NEVER_STORED = { "Cache-Control": "no-store" };

let shop: LocalSite;
let cdn: LocalSite;
let playwright: PlaywrightBrowser;
let chrome: PuppeteerBrowser;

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
  // One Chromium for both: the files a page sends depend on the browser, never on the framework.
  const executablePath = chromium.executablePath();
  playwright = await chromium.launch({ executablePath });
  chrome = await puppeteer.launch({ executablePath, headless: true, defaultViewport: { width: 1280, height: 720, deviceScaleFactor: 1 } });
}, 60_000);

afterAll(async () => {
  await playwright?.close();
  await chrome?.close();
  await shop?.close();
  await cdn?.close();
});

/** What a check sends of a page: its HTML, each resource by its address, what no answer came for. */
function sent(taken: TakenPage) {
  return {
    html: taken.snapshot.html,
    title: taken.snapshot.title,
    resources: taken.read.resources.map(({ url, status, contentType, sha256 }) => ({ url, status, contentType, sha256 })).sort((a, b) => a.url.localeCompare(b.url)),
    unreachable: taken.read.unreachable,
  };
}

async function typedIn(driver: PageDriver, evaluate: (script: string) => Promise<unknown>): Promise<PageDriver> {
  await evaluate(`document.getElementById("name").value = "Ada"`);
  return driver;
}

describe("the same page taken by Playwright and by Puppeteer", () => {
  it("sends the same files: the same HTML, the same resources with the same SHA-256 — the frame of another origin and the sheets of another origin included", async () => {
    const context = await playwright.newContext({ viewport: { width: 1280, height: 720 } });
    const byPlaywright = await context.newPage();
    await byPlaywright.goto(`${shop.url}/shop`, { waitUntil: "load" });
    const byPuppeteer = await chrome.newPage();
    await byPuppeteer.goto(`${shop.url}/shop`, { waitUntil: "load" });

    const fromPlaywright = sent(
      await takePage(await typedIn(playwrightDriver(byPlaywright), (script) => byPlaywright.evaluate(script)), { ignore: [byPlaywright.locator("#now")], check: [] }),
    );
    const fromPuppeteer = sent(await takePage(await typedIn(puppeteerDriver(byPuppeteer), (script) => byPuppeteer.evaluate(script)), { ignore: ["#now"], check: [] }));

    expect(fromPuppeteer).toEqual(fromPlaywright);
    expect(fromPuppeteer.resources.map(({ url }) => url)).toEqual(
      [`${shop.url}/main.css`, `${shop.url}/logo.png`, `${shop.url}/bg.png`, `${cdn.url}/theme.css`, `${cdn.url}/more.css`, `${cdn.url}/t.png`, `${cdn.url}/w.png`].sort(),
    );
    expect(fromPuppeteer.html).toContain("Ada");
    expect(fromPuppeteer.html).toContain("widget");
    await context.close();
    await byPuppeteer.close();
  });

  it("designates a zone by a CSS selector or an element handle, as a locator does — the same selector set", async () => {
    const context = await playwright.newContext({ viewport: { width: 1280, height: 720 } });
    const byPlaywright = await context.newPage();
    await byPlaywright.goto(`${shop.url}/shop`, { waitUntil: "load" });
    const byPuppeteer = await chrome.newPage();
    await byPuppeteer.goto(`${shop.url}/shop`, { waitUntil: "load" });

    const located = await takePage(playwrightDriver(byPlaywright), { ignore: [byPlaywright.locator("#price")], check: [] });
    const bySelector = await takePage(puppeteerDriver(byPuppeteer), { ignore: ["#price"], check: [] });
    const byHandle = await takePage(puppeteerDriver(byPuppeteer), { ignore: [await byPuppeteer.$("#price")], check: [] });

    expect(bySelector.zones).toEqual(located.zones);
    expect(byHandle.zones).toEqual(located.zones);
    await expect(takePage(puppeteerDriver(byPuppeteer), { ignore: [], check: ["#nothing-here"] })).rejects.toBeInstanceOf(ZoneNotFoundError);
    await context.close();
    await byPuppeteer.close();
  });

  it("resizes the viewport and waits for the page's resize", async () => {
    const page = await chrome.newPage();
    await page.goto(`${shop.url}/shop`);
    const driver = puppeteerDriver(page);

    await driver.resize({ width: 390, height: 844 });

    expect(await driver.viewport()).toEqual({ width: 390, height: 844 });
    expect(await page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([390, 844]);
    await page.close();
  });
});
