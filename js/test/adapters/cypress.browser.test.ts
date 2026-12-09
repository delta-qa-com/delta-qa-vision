import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { chromium } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { playwrightDriver } from "../../src/adapters/playwright/driver.js";
import { requireCypressBrowser } from "../../src/adapters/cypress/driver.js";
import { UnsupportedBrowserError } from "../../src/core/errors.js";
import { takePage } from "../../src/core/check.js";
import { startSite, type LocalSite } from "../page-server.js";
import { startDeltaQa, type LocalDeltaQa } from "../vision/local-delta-qa.js";

/**
 * The adapter of Cypress: a real `cypress run`, in Google Chrome, its commands answered by the plugin
 * of the package built (`dist/`), against a local Delta-QA. The page it sends is the one Playwright
 * sends of the same page, in the same Chrome, at the same size.
 */
const run = promisify(execFile);
const ROOT = new URL("../../", import.meta.url);
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const withChrome = existsSync(CHROME);

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const png = (name: string) => Buffer.concat([PNG, Buffer.from(name)]);
const NEVER_STORED = { "Cache-Control": "no-store" };

let shop: LocalSite;
let cdn: LocalSite;
let deltaQa: LocalDeltaQa;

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
  deltaQa = await startDeltaQa(() => ({ result: "PASSED", isNew: false }));
}, 60_000);

afterAll(async () => {
  await deltaQa?.close();
  await shop?.close();
  await cdn?.close();
});

describe("a Cypress browser", () => {
  it("Electron and Firefox are refused, naming the browser to run under", () => {
    expect(() => requireCypressBrowser({ name: "electron", family: "chromium", version: "138" })).toThrow(UnsupportedBrowserError);
    expect(() => requireCypressBrowser({ name: "electron", family: "chromium", version: "138" })).toThrow(/--browser chrome/);
    expect(() => requireCypressBrowser({ name: "firefox", family: "firefox", version: "135" })).toThrow(UnsupportedBrowserError);
    expect(() => requireCypressBrowser({ name: "chrome", family: "chromium", version: "158" })).not.toThrow();
  });
});

describe.runIf(withChrome)("the same page taken by Cypress and by Playwright, in Google Chrome", () => {
  it("a cypress run sends the page Playwright sends: the same HTML, the same resources with the same SHA-256", async () => {
    await run("npm", ["run", "build"], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 });
    await run(process.execPath, ["node_modules/cypress/bin/cypress", "run", "--project", "test/cypress", "--browser", "chrome"], {
      cwd: ROOT,
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, SHOP_URL: shop.url, DELTAQA_API_KEY: "dqa_test", DELTAQA_SERVER_URL: deltaQa.gate.url },
    }).catch((error: { stdout?: string }) => {
      throw new Error(`cypress run failed:\n${error.stdout ?? String(error)}`);
    });

    const check = deltaQa.checks[0]?.request;
    expect(deltaQa.checks).toHaveLength(1);
    expect(check).toMatchObject({ testKey: "shop", name: "Shop", commit: "c0ffee", branch: "main" });
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const environment = check!.environment;
      const page = await (await browser.newContext({ viewport: { width: environment.width, height: environment.height } })).newPage();
      await page.goto(`${shop.url}/shop`, { waitUntil: "load" });
      await page.locator("#name").fill("Ada");
      const taken = await takePage(playwrightDriver(page), { ignore: [page.locator("#now")], check: [] });

      const cited = (resources: readonly { url: string; status: number; contentType?: string; sha256: string }[]) =>
        resources.map(({ url, status, contentType, sha256 }) => ({ url, status, contentType, sha256 })).sort((a, b) => a.url.localeCompare(b.url));
      // Cypress's proxy injects its script at the head of the page under test (integrity of subresources): it
      // is in the page the test sees, and in its HTML — invisible, it draws nothing. All else is the same.
      const injected = /^(<!DOCTYPE html><html><head>)\s*<script type="text\/javascript">[^<]*cypress-stripped-integrity[^<]*<\/script>/;
      expect(check!.html).toMatch(injected);
      expect(check!.html.replace(injected, "$1")).toBe(taken.snapshot.html);
      expect(cited(check!.resources)).toEqual(cited(taken.read.resources));
      // The same zone, but the texts around it: Cypress's script is one of them.
      const withoutNeighbours = (zones: unknown) => JSON.parse(JSON.stringify(zones), (key, value) => (key === "neighborTexts" ? undefined : value));
      expect(withoutNeighbours(check!.zones)).toEqual(withoutNeighbours(taken.zones));
      expect(JSON.stringify(check!.zones)).toContain("cypress-stripped-integrity");
      expect(check!.html).toContain("Ada");
    } finally {
      await browser.close();
    }
  }, 300_000);
});
