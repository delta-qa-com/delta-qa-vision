import { chromium, type Browser as PlaywrightBrowser } from "@playwright/test";
import puppeteer, { type Browser as PuppeteerBrowser, type Page as PuppeteerPage } from "puppeteer-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { playwrightDriver } from "../../src/adapters/playwright/driver.js";
import { connectTestCafe, type TestCafeController } from "../../src/adapters/testcafe/driver.js";
import { UnsupportedBrowserError } from "../../src/core/errors.js";
import { takePage, type TakenPage } from "../../src/core/launch.js";
import { startSite, type LocalSite } from "../page-server.js";

/**
 * The adapter of TestCafe: from the session of Chromium's protocol TestCafe gives a test, it reaches its
 * Chrome and takes the page of the test. TestCafe itself asks macOS for the right to record the screen
 * before it runs: here its controller is played, on a real Chrome opened with a port of the protocol,
 * as TestCafe opens it.
 */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const png = (name: string) => Buffer.concat([PNG, Buffer.from(name)]);
const NEVER_STORED = { "Cache-Control": "no-store" };
const PORT = 9_517;

let shop: LocalSite;
let cdn: LocalSite;
let chrome: PuppeteerBrowser;
let playwright: PlaywrightBrowser;

beforeAll(async () => {
  shop = await startSite();
  cdn = await startSite();
  shop.pages.set(
    "/shop",
    `<!doctype html><html><head><title>Shop</title><link rel="stylesheet" href="${cdn.url}/theme.css"></head>
      <body><input id="name" value=""><time id="now">12:00</time><iframe src="${cdn.url}/widget" width="100" height="40"></iframe></body></html>`,
  );
  cdn.files.set("/theme.css", { type: "text/css", body: ".t { background: url(t.png) }", headers: NEVER_STORED });
  cdn.files.set("/t.png", { type: "image/png", body: png("t"), headers: NEVER_STORED });
  cdn.files.set("/w.png", { type: "image/png", body: png("w"), headers: NEVER_STORED });
  cdn.pages.set("/widget", '<!doctype html><html><body><img src="/w.png"><b>widget</b></body></html>');
  const executablePath = chromium.executablePath();
  chrome = await puppeteer.launch({ executablePath, headless: true, args: [`--remote-debugging-port=${PORT}`, "--window-size=1280,720"], defaultViewport: null });
  playwright = await chromium.launch({ executablePath });
}, 60_000);

afterAll(async () => {
  await chrome?.close();
  await playwright?.close();
  await shop?.close();
  await cdn?.close();
});

/** The controller TestCafe gives a test in Chrome, its session on `page`. */
function controllerOn(page: PuppeteerPage, engine = "Blink"): TestCafeController {
  return {
    browser: { name: engine === "Blink" ? "Chrome" : "Firefox", version: "158", engine: { name: engine } },
    getCurrentCDPSession: async () => ({ host: "127.0.0.1", port: PORT, Target: { getTargetInfo: async () => ({ targetInfo: { targetId: "page", url: page.url() } }) } }),
  };
}

function sent(taken: TakenPage) {
  return {
    html: taken.snapshot.html,
    resources: taken.read.resources.map(({ url, status, contentType, sha256 }) => ({ url, status, contentType, sha256 })).sort((a, b) => a.url.localeCompare(b.url)),
    unreachable: taken.read.unreachable,
  };
}

describe("the page of a TestCafe test", () => {
  it("is reached by the port of the session TestCafe gives, and sends the files Playwright sends of the same page", async () => {
    const page = await chrome.newPage();
    await page.goto(`${shop.url}/shop`, { waitUntil: "load" });
    await page.type("#name", "Ada");
    const testCafe = await connectTestCafe(controllerOn(page));
    try {
      const size = (await testCafe.driver.viewport()) ?? { width: 0, height: 0 };
      const other = await (await playwright.newContext({ viewport: size })).newPage();
      await other.goto(`${shop.url}/shop`, { waitUntil: "load" });
      await other.locator("#name").fill("Ada");

      const fromTestCafe = sent(await takePage(testCafe.driver, { ignore: ["#now"], check: [] }));
      const fromPlaywright = sent(await takePage(playwrightDriver(other), { ignore: [other.locator("#now")], check: [] }));

      expect(fromTestCafe).toEqual(fromPlaywright);
      expect(fromTestCafe.html).toContain("Ada");
    } finally {
      await testCafe.disconnect();
      await page.close();
    }
  });

  it("a size of a check is taken by the emulation, then the page gets back the size of its window", async () => {
    const page = await chrome.newPage();
    await page.goto(`${shop.url}/shop`);
    const testCafe = await connectTestCafe(controllerOn(page));
    try {
      const before = await testCafe.driver.viewport();
      await testCafe.driver.resize({ width: 390, height: 844 });
      expect(await testCafe.driver.viewport()).toEqual({ width: 390, height: 844 });
      await testCafe.driver.resize(before as { width: number; height: number });
      expect(await testCafe.driver.viewport()).toEqual(before);
      expect(page.viewport()).toBeNull();
    } finally {
      await testCafe.disconnect();
      await page.close();
    }
  });

  it("a test outside Chrome, Chromium or Edge is refused; a test without the session of native automation names it", async () => {
    const page = await chrome.newPage();
    try {
      await expect(connectTestCafe(controllerOn(page, "Gecko"))).rejects.toBeInstanceOf(UnsupportedBrowserError);
      await expect(connectTestCafe({ ...controllerOn(page), getCurrentCDPSession: async () => undefined })).rejects.toThrow(/native automation/);
    } finally {
      await page.close();
    }
  });
});
