// Takes a page with the JavaScript SDK, its Playwright adapter, in Google Chrome, and prints what a
// check would send of it: the reference every other SDK is held to — the same files for the same page
// (SameFilesAsJavaScriptBrowserTest of the Java SDK, test_same_files of the Python SDK…).
// Arguments: the address, the width, the height, the value typed in #name, the selector of the zone to ignore.
// It reads the build of the JavaScript SDK (dist/): run `npm run build` in js/ first.
import { createRequire } from "node:module";

const sdk = new URL("../../", import.meta.url);
const { chromium } = createRequire(new URL("package.json", sdk))("@playwright/test");
const { playwrightDriver } = await import(new URL("dist/esm/adapters/playwright/driver.js", sdk).href);
const { takePage } = await import(new URL("dist/esm/core/launch.js", sdk).href);

const [url, width, height, typed, ignored] = process.argv.slice(2);
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await (await browser.newContext({ viewport: { width: Number(width), height: Number(height) } })).newPage();
  await page.goto(url, { waitUntil: "load" });
  await page.evaluate((value) => {
    document.getElementById("name").value = value;
  }, typed);
  const taken = await takePage(playwrightDriver(page), { ignore: [page.locator(ignored)], check: [] });
  process.stdout.write(
    JSON.stringify({
      html: taken.snapshot.html,
      resources: taken.read.resources.map(({ url, status, contentType, sha256 }) => ({ url, status, contentType, sha256 })),
      zones: taken.zones,
    }),
  );
} finally {
  await browser.close();
}
