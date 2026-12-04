import { chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenLaunchRequest } from "../../src/core/contract.js";
import { DuplicateCheckNameError, open, UnsupportedDensityError, VisionTestFailedError } from "../../src/index.js";
import { startSite, type LocalSite } from "../page-server.js";
import { APP_URL, startDeltaQa, type Decision, type LocalDeltaQa } from "./local-delta-qa.js";

/**
 * The Vision API: `open`, `check`, `close` on a real Chromium driven by Playwright, the
 * pages of a local site sent to a local Delta-QA that decides each launch.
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

/** A local Delta-QA that decides every launch the same, reached as a CI reaches it. */
async function deltaQaDeciding(decide: (request: OpenLaunchRequest) => Decision): Promise<LocalDeltaQa> {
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

describe("a Vision test, opened, checked, closed", () => {
  it("passes on PASSED: recognised by (app, id), its name only shown, the check sent before the close", async () => {
    const local = await deltaQaDeciding(() => ({ result: "PASSED", isNew: false }));
    const page = await newPage();

    const vision = await open(page, { id: "checkout", name: "Checkout", app: "Shop", commit: "a1b2c3d", tag: null, branch: "main", baseBranch: null });
    await page.goto(`${site.url}/cart`);
    const check = await vision.check("Cart");

    expect(calls(local)).toEqual([
      "POST /launches",
      "POST /resources/missing",
      "PUT /resources/{sha256}",
      "PUT /resources/{sha256}",
      "PUT /resources/{sha256}",
      "POST /launches/cmp-1/checks",
    ]);
    expect(check).toMatchObject({ name: "Cart", sentResources: 3, sizes: [{ size: { width: 1280, height: 720 }, step: 1 }] });

    const results = await vision.close();

    expect(local.launches[0]?.request).toEqual({
      appName: "Shop",
      testKey: "checkout",
      testName: "Checkout",
      commit: "a1b2c3d",
      branch: "main",
      environment: { browser: "CHROMIUM", width: 1280, height: 720, language: "en-US", timezone: expect.any(String), colorScheme: "LIGHT" },
    });
    expect(local.launches[0]?.checks.map((one) => one.name)).toEqual(["Cart"]);
    expect(results).toEqual({
      testName: "Checkout",
      commit: "a1b2c3d",
      commitUrl: `${APP_URL}/ci/commit/a1b2c3d`,
      launches: [{ size: { width: 1280, height: 720 }, result: "PASSED", isNew: false, comparisonUrl: `${APP_URL}/comparisons/cmp-1` }],
    });
  });

  it("lets the test pass on NEW", async () => {
    await deltaQaDeciding(() => ({ result: "NEW", isNew: true }));
    const page = await newPage();
    await page.goto(`${site.url}/cart`);

    const vision = await open(page, { ...RUN, id: "checkout", name: "Checkout" });
    await vision.check("Cart");

    await expect(vision.close()).resolves.toMatchObject({ launches: [{ result: "NEW", isNew: true }] });
  });

  it.each<Decision>([
    { result: "UNRESOLVED", isNew: false },
    { result: "REJECTED", isNew: false },
    { result: "FAILED", isNew: false },
  ])("fails the test on $result (isNew $isNew), the message giving the link of the commit — never the key", async (decision) => {
    await deltaQaDeciding(() => decision);
    const page = await newPage();
    await page.goto(`${site.url}/cart`);
    const vision = await open(page, { id: "checkout", name: "Checkout", commit: "release/2.3", tag: null, branch: "main", baseBranch: null });
    await vision.check("Cart");

    const failure = await vision.close().then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(VisionTestFailedError);
    const message = (failure as Error).message;
    expect(message).toContain(`${APP_URL}/ci/commit/release%2F2.3`);
    expect(message).toContain(`1280×720: ${decision.result}${decision.isNew ? " (new test)" : ""}`);
    expect(message).not.toContain(KEY);
    expect((failure as VisionTestFailedError).results.commitUrl).toBe(`${APP_URL}/ci/commit/release%2F2.3`);
  });

  it("sends the branch, the tag and the base branch given, neither of the last two written null, and never a base branch equal to the branch", async () => {
    const local = await deltaQaDeciding(() => ({ result: "PASSED", isNew: false }));
    const page = await newPage();

    await (await open(page, { ...RUN, id: "a", name: "A" })).close();
    await (await open(page, { id: "b", name: "B", commit: "a1b2c3d", tag: "v2.3", branch: "feature/cart", baseBranch: "main" })).close();
    await (await open(page, { id: "c", name: "C", commit: "a1b2c3d", tag: null, branch: "main", baseBranch: "main" })).close();

    const [a, b, c] = local.launches.map((launch) => launch.request);
    expect(a).toMatchObject({ commit: "a1b2c3d", branch: "main" });
    for (const absent of ["tag", "baseBranch", "appName"]) {
      expect(a).not.toHaveProperty(absent);
    }
    expect(b).toMatchObject({ commit: "a1b2c3d", tag: "v2.3", branch: "feature/cart", baseBranch: "main" });
    expect(c).toMatchObject({ branch: "main" });
    expect(c).not.toHaveProperty("baseBranch");
    expect(c).not.toHaveProperty("tag");
  });
});

describe("closing twice", () => {
  it.each<Decision>([
    { result: "PASSED", isNew: false },
    { result: "UNRESOLVED", isNew: false },
  ])("gives the same verdict on $result, without an error of its own nor a second call to Delta-QA — awaited or side by side", async (decision) => {
    const local = await deltaQaDeciding(() => decision);
    const page = await newPage();
    const vision = await open(page, { id: "checkout", name: "Checkout", commit: "c0ffee", tag: null, branch: "main", baseBranch: null });
    const verdict = (promise: Promise<unknown>) => promise.then((results) => ({ results }), (error: unknown) => ({ error }));

    const [first, beside] = await Promise.all([verdict(vision.close()), verdict(vision.close())]);
    const callsBefore = local.gate.received.length;
    const again = await verdict(vision.close());

    expect(beside).toEqual(first);
    expect(again).toEqual(first);
    if ("error" in first) {
      expect(first.error).toBeInstanceOf(VisionTestFailedError);
      expect((again as { error: unknown }).error).toBe(first.error);
    }
    expect(local.gate.received).toHaveLength(callsBefore);
    expect(calls(local).filter((call) => call.endsWith("/close"))).toHaveLength(1);
    await expect(vision.check("After")).rejects.toThrow("check after close: this Vision test is closed");
  });
});

describe("a Vision test the server closed, left without a check for its delay", () => {
  it("close() reads the verdict of each size instead of throwing LAUNCH_CLOSED", async () => {
    const local = await deltaQaDeciding(() => ({ result: "UNRESOLVED", isNew: false }));
    const page = await newPage();
    const vision = await open(page, { id: "checkout", name: "Checkout", commit: "c0ffee", tag: null, branch: "main", baseBranch: null, sizes: [{ width: 800, height: 600 }, { width: 375, height: 667 }] });
    await page.goto(`${site.url}/cart`);
    await vision.check("Cart");
    local.closeIdleLaunches();

    const failure = await vision.close().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(VisionTestFailedError);
    expect((failure as Error).message).not.toContain("LAUNCH_CLOSED");
    expect((failure as VisionTestFailedError).results.launches.map((launch) => launch.result)).toEqual(["UNRESOLVED", "UNRESOLVED"]);
    expect(calls(local).filter((call) => call.endsWith("/close") || call.startsWith("GET")).sort()).toEqual([
      "GET /launches/cmp-1",
      "GET /launches/cmp-2",
      "POST /launches/cmp-1/close",
      "POST /launches/cmp-2/close",
    ]);
  });
});

describe("a check, in several sizes", () => {
  it("takes one page per size, the page resized in the test's browser, one launch per size, the resources sent once", async () => {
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
    const results = await vision.close();

    expect(local.launches.map((launch) => [launch.request.environment.width, launch.request.environment.height])).toEqual([
      [1024, 700],
      [375, 667],
    ]);
    expect(local.launches.map((launch) => launch.checks.length)).toEqual([1, 1]);
    expect(local.launches[0]?.checks[0]?.html).toContain("laid out at 1024x700");
    expect(local.launches[1]?.checks[0]?.html).toContain("laid out at 375x667");
    expect(calls(local).filter((call) => call === "POST /resources/missing")).toHaveLength(1);
    expect(local.sent).toHaveLength(3); // the sheet, the logo, the paper of the sheet: once each
    expect(new Set(local.sent).size).toBe(3);
    expect(local.launches[1]?.checks[0]?.resources.map((one) => one.sha256).sort()).toEqual([...local.sent].sort());
    expect(check.sentResources).toBe(3);
    expect(check.sizes.map((one) => one.size)).toEqual([
      { width: 1024, height: 700 },
      { width: 375, height: 667 },
    ]);
    expect(results.launches.map((launch) => launch.comparisonUrl)).toEqual([`${APP_URL}/comparisons/cmp-1`, `${APP_URL}/comparisons/cmp-2`]);
    expect(page.viewportSize()).toEqual({ width: 1280, height: 720 });
    expect(await page.evaluate(() => [innerWidth, innerHeight])).toEqual([1280, 720]);
  });

  it("fails the test when one size of several is UNRESOLVED, naming that size", async () => {
    await deltaQaDeciding((request) => ({ result: request.environment.width === 375 ? "UNRESOLVED" : "PASSED", isNew: false }));
    const page = await newPage();
    await page.goto(`${site.url}/cart`);
    const vision = await open(page, { id: "checkout", name: "Checkout", commit: "c0ffee", tag: null, branch: "main", baseBranch: null, sizes: [{ width: 1024, height: 700 }, { width: 375, height: 667 }] });
    await vision.check("Cart");

    await expect(vision.close()).rejects.toThrow(`the Vision test "Checkout" did not pass — 375×667: UNRESOLVED. Judge it in Delta-QA: ${APP_URL}/ci/commit/c0ffee`);
  });

  it("refuses sizes declared twice, before any launch", async () => {
    const local = await deltaQaDeciding(() => ({ result: "PASSED", isNew: false }));
    const page = await newPage();

    await expect(open(page, { ...RUN, id: "a", name: "A", sizes: [{ width: 375, height: 667 }, { width: 375, height: 667 }] })).rejects.toThrow(
      "The size 375x667 is declared twice",
    );
    expect(local.gate.received).toEqual([]);
  });
});

describe("the name of a check", () => {
  it("refuses a name already taken in this test at once, naming it — nothing taken nor sent", async () => {
    const local = await deltaQaDeciding(() => ({ result: "PASSED", isNew: false }));
    const page = await newPage();
    await page.goto(`${site.url}/cart`);
    const vision = await open(page, { ...RUN, id: "checkout", name: "Checkout" });
    await vision.check("Cart");
    const before = local.gate.received.length;

    const duplicate = vision.check("Cart");

    await expect(duplicate).rejects.toThrow(DuplicateCheckNameError);
    await expect(duplicate).rejects.toThrow('The check "Cart" is already taken in this Vision test');
    expect(local.gate.received).toHaveLength(before);
  });

  it("accepts the same name in another test", async () => {
    const local = await deltaQaDeciding(() => ({ result: "PASSED", isNew: false }));
    const page = await newPage();
    await page.goto(`${site.url}/cart`);

    await (await open(page, { ...RUN, id: "a", name: "A" })).check("Cart");
    await (await open(page, { ...RUN, id: "b", name: "B" })).check("Cart");

    expect(local.launches.map((launch) => launch.checks.map((one) => one.name))).toEqual([["Cart"], ["Cart"]]);
  });
});

describe("the settings of open, at run time", () => {
  it("refuses a setting it does not know, naming it, before any launch — the JavaScript caller has no compiler", async () => {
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
  ])("refuses %s, naming it, before any launch — only null, written, says a value does not exist, never for the commit nor the branch", async (_what, run, message) => {
    const local = await deltaQaDeciding(() => ({ result: "PASSED", isNew: false }));
    const page = await newPage();
    const settings = { id: "a", name: "A", ...run } as unknown as Parameters<typeof open>[1];

    await expect(open(page, settings)).rejects.toThrow(TypeError);
    await expect(open(page, settings)).rejects.toThrow(message);
    expect(local.gate.received).toEqual([]);
  });
});

describe("the density of the test's browser", () => {
  it("a browser at density 2 opens no launch: UnsupportedDensityError, nothing sent", async () => {
    const local = await deltaQaDeciding(() => ({ result: "PASSED", isNew: false }));
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 });
    contexts.push(context);
    const page = await context.newPage();
    await page.goto(`${site.url}/cart`);

    await expect(open(page, { ...RUN, id: "checkout", name: "Checkout" })).rejects.toBeInstanceOf(UnsupportedDensityError);
    expect(calls(local)).toEqual([]);
  });

  it("a check taken once the density left 1 is refused: nothing but the launch sent", async () => {
    const local = await deltaQaDeciding(() => ({ result: "PASSED", isNew: false }));
    const page = await newPage();
    const vision = await open(page, { ...RUN, id: "checkout", name: "Checkout" });
    await page.goto(`${site.url}/cart`);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 2, mobile: false });

    await expect(vision.check("Cart")).rejects.toThrow(/density of 2 .*deviceScaleFactor: 1/);
    expect(calls(local)).toEqual(["POST /launches"]);
  });
});
