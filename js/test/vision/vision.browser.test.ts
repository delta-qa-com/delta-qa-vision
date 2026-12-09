import { chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SendCheckRequest } from "../../src/core/contract.js";
import { open, UnsupportedDensityError } from "../../src/index.js";
import { startSite, type LocalSite } from "../page-server.js";
import { APP_URL, startDeltaQa, type Decision, type LocalDeltaQa } from "./local-delta-qa.js";

/**
 * The Vision API: `open`, then `check`, on a real Chromium driven by Playwright, the pages of a local
 * site sent to a local Delta-QA, each check alone.
 */
const KEY = "dqa_v1s10n-key"; // gitleaks:allow — a fake key the tests prove never shown
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const CART = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Cart</title>
  <link rel="stylesheet" href="/cart.css">
</head><body>
  <img src="/logo.png">
  <p id="layout"></p>
  <script>
    const lay = () => { document.getElementById("layout").textContent = "laid out at " + innerWidth + "x" + innerHeight; };
    lay();
    addEventListener("resize", lay);
  </script>
</body></html>`;

let browser: Browser;
let site: LocalSite;
let deltaQa: LocalDeltaQa | undefined;
const contexts: BrowserContext[] = [];

beforeAll(async () => {
  browser = await chromium.launch();
  site = await startSite();
  site.pages.set("/cart", CART);
  site.files.set("/cart.css", { type: "text/css", body: 'body { background: url("/paper.png"); }' });
  site.files.set("/logo.png", { type: "image/png", body: PNG });
  site.files.set("/paper.png", { type: "image/png", body: Buffer.concat([PNG, Buffer.from("paper")]) });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await site?.close();
});

beforeEach(() => {
  vi.stubEnv("DELTAQA_API_KEY", KEY);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(contexts.splice(0).map((context) => context.close()));
  await deltaQa?.close();
  deltaQa = undefined;
});

/** A local Delta-QA that decides every check the same, reached as a CI reaches it. */
async function deltaQaDeciding(decide: (request: SendCheckRequest) => Decision): Promise<LocalDeltaQa> {
  deltaQa = await startDeltaQa(decide);
  vi.stubEnv("DELTAQA_SERVER_URL", deltaQa.gate.url);
  return deltaQa;
}

async function newPage(viewport = { width: 1280, height: 720 }): Promise<Page> {
  const context = await browser.newContext({ viewport });
  contexts.push(context);
  return context.newPage();
}

const calls = (local: LocalDeltaQa) =>
  local.gate.received.map((request) => `${request.method} ${request.path.replace("/api/vision/v1", "").replace(/\/resources\/[0-9a-f]{64}$/, "/resources/{sha256}")}`);

/** What a Vision test gives when the commit has no tag and the run no base branch: `null`, written. */
const RUN = { commit: "a1b2c3d", tag: null, branch: "main", baseBranch: null } as const;

describe("a Vision test, opened then checked", () => {
  it("sends nothing at the open; a check sends its resources, then itself alone with its test, its environment, its commit and its name", async () => {
    const local = await deltaQaDeciding(() => ({ result: "PASSED", isNew: false }));
    const page = await newPage();

    const vision = await open(page, { id: "checkout", name: "Checkout", app: "Shop", commit: "a1b2c3d", tag: null, branch: "main", baseBranch: null });
    expect(calls(local)).toEqual([]);
    await page.goto(`${site.url}/cart`);
    const check = await vision.check("Cart");

    expect(calls(local)).toEqual([
      "POST /resources/missing",
      "PUT /resources/{sha256}",
      "PUT /resources/{sha256}",
      "PUT /resources/{sha256}",
      "POST /checks",
    ]);
    const { url, title, html, engineStyles, resources, ...box } = local.checks[0]?.request as SendCheckRequest;
    expect(box).toEqual({
      appName: "Shop",
      testKey: "checkout",
      testName: "Checkout",
      commit: "a1b2c3d",
      branch: "main",
      name: "Cart",
      environment: { browser: "CHROMIUM", width: 1280, height: 720, language: "en-US", timezone: expect.any(String), colorScheme: "LIGHT" },
    });
    expect({ url, title, resources: resources.length }).toEqual({ url: `${site.url}/cart`, title: "Cart", resources: 3 });
    expect(html).toContain("laid out at 1280x720");
    expect(engineStyles).toEqual(expect.any(String));
    expect(check).toEqual({
      name: "Cart",
      sentResources: 3,
      sizes: [
        {
          size: { width: 1280, height: 720 },
          checkId: "chk-1",
          isNew: false,
          comparisonUrl: `${APP_URL}/comparisons/chk-1`,
          unreadableCanvases: [],
          unreachableResources: [],
        },
      ],
    });
  });

  it("says a check is new when Delta-QA has no check of its name to compare to", async () => {
    await deltaQaDeciding(() => ({ result: "NEW", isNew: true }));
    const page = await newPage();
    await page.goto(`${site.url}/cart`);

    const vision = await open(page, { ...RUN, id: "checkout", name: "Checkout" });

    await expect(vision.check("Cart")).resolves.toMatchObject({ sizes: [{ isNew: true }] });
  });

  it("sends the branch, the tag and the base branch given, neither of the last two written null, and never a base branch equal to the branch", async () => {
    const local = await deltaQaDeciding(() => ({ result: "PASSED", isNew: false }));
    const page = await newPage();
    await page.goto(`${site.url}/cart`);

    await (await open(page, { ...RUN, id: "a", name: "A" })).check("Cart");
    await (await open(page, { id: "b", name: "B", commit: "a1b2c3d", tag: "v2.3", branch: "feature/cart", baseBranch: "main" })).check("Cart");
    await (await open(page, { id: "c", name: "C", commit: "a1b2c3d", tag: null, branch: "main", baseBranch: "main" })).check("Cart");

    const [a, b, c] = local.checks.map((check) => check.request);
    expect(a).toMatchObject({ commit: "a1b2c3d", branch: "main" });
    for (const absent of ["tag", "baseBranch", "appName"]) {
      expect(a).not.toHaveProperty(absent);
    }
    expect(b).toMatchObject({ commit: "a1b2c3d", tag: "v2.3", branch: "feature/cart", baseBranch: "main" });
    expect(c).toMatchObject({ branch: "main" });
    expect(c).not.toHaveProperty("baseBranch");
    expect(c).not.toHaveProperty("tag");
  });

  it("has no close: nothing waits for a verdict in the test", async () => {
    await deltaQaDeciding(() => ({ result: "PASSED", isNew: false }));
    const vision = await open(await newPage(), { ...RUN, id: "checkout", name: "Checkout" });

    expect("close" in vision).toBe(false);
    expect("closed" in vision).toBe(false);
  });
});

describe("a check, in several sizes", () => {
  it("takes one page per size, the page resized in the test's browser, one check per size, the resources sent once", async () => {
    const local = await deltaQaDeciding(() => ({ result: "PASSED", isNew: false }));
    const page = await newPage();
    await page.goto(`${site.url}/cart`);

    const vision = await open(page, {
      ...RUN,
      id: "checkout",
      name: "Checkout",
      sizes: [
        { width: 1024, height: 700 },
        { width: 375, height: 667 },
      ],
    });
    const check = await vision.check("Cart");

    const requests = local.checks.map((one) => one.request);
    expect(requests.map((request) => [request.environment.width, request.environment.height])).toEqual([
      [1024, 700],
      [375, 667],
    ]);
    expect(requests.map((request) => request.name)).toEqual(["Cart", "Cart"]);
    expect(requests[0]?.html).toContain("laid out at 1024x700");
    expect(requests[1]?.html).toContain("laid out at 375x667");
    expect(calls(local).filter((call) => call === "POST /resources/missing")).toHaveLength(1);
    expect(local.sent).toHaveLength(3); // the sheet, the logo, the paper of the sheet: once each
    expect(new Set(local.sent).size).toBe(3);
    expect(requests[1]?.resources.map((one) => one.sha256).sort()).toEqual([...local.sent].sort());
    expect(check.sentResources).toBe(3);
    expect(check.sizes.map((one) => [one.size, one.comparisonUrl])).toEqual([
      [{ width: 1024, height: 700 }, `${APP_URL}/comparisons/chk-1`],
      [{ width: 375, height: 667 }, `${APP_URL}/comparisons/chk-2`],
    ]);
    expect(page.viewportSize()).toEqual({ width: 1280, height: 720 });
    expect(await page.evaluate(() => [innerWidth, innerHeight])).toEqual([1280, 720]);
  });

  it("refuses sizes declared twice, nothing sent", async () => {
    const local = await deltaQaDeciding(() => ({ result: "PASSED", isNew: false }));
    const page = await newPage();

    await expect(open(page, { ...RUN, id: "a", name: "A", sizes: [{ width: 375, height: 667 }, { width: 375, height: 667 }] })).rejects.toThrow(
      "The size 375x667 is declared twice",
    );
    expect(local.gate.received).toEqual([]);
  });
});

describe("the name of a check", () => {
  it.each<[string, unknown]>([
    ["left out", undefined],
    ["empty", ""],
    ["not a text", 42],
  ])("is required: a name %s is refused at once, nothing taken nor sent", async (_what, name) => {
    const local = await deltaQaDeciding(() => ({ result: "PASSED", isNew: false }));
    const page = await newPage();
    await page.goto(`${site.url}/cart`);
    const vision = await open(page, { ...RUN, id: "checkout", name: "Checkout" });

    await expect(vision.check(name as string)).rejects.toThrow(
      new TypeError("A check of the Vision API needs its name, a text that is not empty: the name alone pairs it with its reference"),
    );
    expect(local.gate.received).toEqual([]);
  });

  it("sends a name sent again in this test a second time, without an error: the last one replaces the former in Delta-QA", async () => {
    const local = await deltaQaDeciding(() => ({ result: "PASSED", isNew: false }));
    const page = await newPage();
    await page.goto(`${site.url}/cart`);
    const vision = await open(page, { ...RUN, id: "checkout", name: "Checkout" });

    await vision.check("Cart");
    const again = await vision.check("Cart");

    expect(again.name).toBe("Cart");
    expect(local.checks.map((check) => [check.request.testKey, check.request.name])).toEqual([
      ["checkout", "Cart"],
      ["checkout", "Cart"],
    ]);
  });

  it("accepts the same name in another test", async () => {
    const local = await deltaQaDeciding(() => ({ result: "PASSED", isNew: false }));
    const page = await newPage();
    await page.goto(`${site.url}/cart`);

    await (await open(page, { ...RUN, id: "a", name: "A" })).check("Cart");
    await (await open(page, { ...RUN, id: "b", name: "B" })).check("Cart");

    expect(local.checks.map((check) => [check.request.testKey, check.request.name])).toEqual([
      ["a", "Cart"],
      ["b", "Cart"],
    ]);
  });
});

describe("the settings of open, at run time", () => {
  it("refuses a setting it does not know, naming it, nothing sent — the JavaScript caller has no compiler", async () => {
    const local = await deltaQaDeciding(() => ({ result: "PASSED", isNew: false }));
    const page = await newPage();
    const settings = { ...RUN, id: "a", name: "A", matchLevel: "Layout" } as unknown as Parameters<typeof open>[1];

    await expect(open(page, settings)).rejects.toThrow("Unknown setting of a Vision test: matchLevel");
    expect(local.gate.received).toEqual([]);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["a commit left out", { tag: null, branch: "main", baseBranch: null }, "The setting commit of a Vision test is required, a text that is not empty — the git commit tested, e.g. process.env.GITHUB_SHA; got nothing (left out, or a variable of the CI not set)"],
    ["a commit null", { commit: null, tag: null, branch: "main", baseBranch: null }, "The setting commit of a Vision test is required, a text that is not empty — the git commit tested, e.g. process.env.GITHUB_SHA; got null"],
    ["an empty commit", { commit: "", tag: null, branch: "main", baseBranch: null }, "The setting commit of a Vision test is required, a text that is not empty — the git commit tested, e.g. process.env.GITHUB_SHA; got an empty text"],
    ["a tag left out", { commit: "a1", branch: "main", baseBranch: null }, "The setting tag of a Vision test is required, a text that is not empty or null when there is none; got nothing (left out, or a variable of the CI not set)"],
    ["a branch left out", { commit: "a1", tag: null, baseBranch: null }, "The setting branch of a Vision test is required, a text that is not empty — the branch tested, e.g. process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME; got nothing (left out, or a variable of the CI not set)"],
    ["a branch null", { commit: "a1", tag: null, branch: null, baseBranch: null }, "The setting branch of a Vision test is required, a text that is not empty — the branch tested, e.g. process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME; got null"],
    ["an empty branch", { commit: "a1", tag: null, branch: "", baseBranch: null }, "The setting branch of a Vision test is required, a text that is not empty — the branch tested, e.g. process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME; got an empty text"],
    ["a branch that is no text", { commit: "a1", tag: null, branch: 42, baseBranch: null }, "The setting branch of a Vision test is required, a text that is not empty — the branch tested, e.g. process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME; got a number"],
    ["a base branch left out", { commit: "a1", tag: null, branch: "main" }, "The setting baseBranch of a Vision test is required, a text that is not empty or null when there is none; got nothing"],
    ["an empty base branch", { commit: "a1", tag: null, branch: "main", baseBranch: "" }, "The setting baseBranch of a Vision test is required, a text that is not empty or null when there is none; got an empty text (write null when there is none)"],
    ["saveNewTests, gone from the Vision API", { commit: "a1", tag: null, branch: "main", baseBranch: null, saveNewTests: true }, "Unknown setting of a Vision test: saveNewTests"],
  ])("refuses %s, naming it, nothing sent — only null, written, says a value does not exist, never for the commit nor the branch", async (_what, run, message) => {
    const local = await deltaQaDeciding(() => ({ result: "PASSED", isNew: false }));
    const page = await newPage();
    const settings = { id: "a", name: "A", ...run } as unknown as Parameters<typeof open>[1];

    await expect(open(page, settings)).rejects.toThrow(TypeError);
    await expect(open(page, settings)).rejects.toThrow(message);
    expect(local.gate.received).toEqual([]);
  });
});

describe("the density of the test's browser", () => {
  it("a browser at density 2 opens no Vision test: UnsupportedDensityError, nothing sent", async () => {
    const local = await deltaQaDeciding(() => ({ result: "PASSED", isNew: false }));
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 });
    contexts.push(context);
    const page = await context.newPage();
    await page.goto(`${site.url}/cart`);

    await expect(open(page, { ...RUN, id: "checkout", name: "Checkout" })).rejects.toBeInstanceOf(UnsupportedDensityError);
    expect(calls(local)).toEqual([]);
  });

  it("a check taken once the density left 1 is refused: nothing sent", async () => {
    const local = await deltaQaDeciding(() => ({ result: "PASSED", isNew: false }));
    const page = await newPage();
    const vision = await open(page, { ...RUN, id: "checkout", name: "Checkout" });
    await page.goto(`${site.url}/cart`);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 2, mobile: false });

    await expect(vision.check("Cart")).rejects.toThrow(/density of 2 .*deviceScaleFactor: 1/);
    expect(calls(local)).toEqual([]);
  });
});
