import { chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SelectorSet } from "../../src/core/contract.js";
import { open, ZoneNotFoundError } from "../../src/index.js";
import { startSite, type LocalSite } from "../page-server.js";
import { refusedZoneOf, startDeltaQa, type LocalDeltaQa } from "./local-delta-qa.js";

/**
 * The zones of a check: `check(name, { ignore, region })` on a real Chromium, each element
 * designated in the page by the capture script, sent to a local Delta-QA that
 * refuses a zone the contract refuses.
 */
const KEY = "dqa_z0nes-key"; // gitleaks:allow — a fake key
const SHOP = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Shop</title></head><body style="margin:0">
  <header id="top"><h1>Shop</h1></header>
  <aside id="advert" style="height:250px">Today only</aside>
  <section id="basket"><p class="line">Tea</p><p class="line">Cake</p><time>10:42</time></section>
  <iframe srcdoc="<p id='inside'>framed</p>"></iframe>
  <script>
    const lay = () => {
      const burger = document.getElementById("burger");
      if (innerWidth < 500 && !burger) {
        document.body.insertAdjacentHTML("afterbegin", '<nav id="burger">Menu</nav>');
      } else if (innerWidth >= 500 && burger) {
        burger.remove();
      }
    };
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
  site.pages.set("/shop", SHOP);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await site?.close();
});

beforeEach(async () => {
  vi.stubEnv("DELTAQA_API_KEY", KEY);
  deltaQa = await startDeltaQa(() => ({ result: "PASSED", isNew: false }));
  vi.stubEnv("DELTAQA_SERVER_URL", deltaQa.gate.url);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(contexts.splice(0).map((context) => context.close()));
  await deltaQa?.close();
  deltaQa = undefined;
});

async function shop(): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  contexts.push(context);
  const page = await context.newPage();
  await page.goto(`${site.url}/shop`);
  return page;
}

const local = (): LocalDeltaQa => {
  if (deltaQa === undefined) {
    throw new Error("no local Delta-QA");
  }
  return deltaQa;
};

/** The first CSS candidate of a set: the working selector Delta-QA gives its zone. */
const workingSelector = (set: SelectorSet | undefined) => set?.selectors.find((one) => one.kind === "CSS" || one.kind === "HIERARCHICAL")?.value;

describe("the zones of a check", () => {
  it("sends each zone by the selector set the capture script builds in the page — to ignore, and the region alone to check — accepted by the contract", async () => {
    const page = await shop();
    const vision = await open(page, { id: "shop", name: "Shop", commit: "c1", tag: null, branch: "main", baseBranch: null });

    await vision.check("Basket", { ignore: [page.locator("#advert"), page.locator("time")], region: page.locator("#basket") });
    await vision.close();

    const check = local().launches[0]?.checks[0];
    expect(check?.zones?.ignore?.map((zone) => workingSelector(zone.selectorSet))).toEqual(["#advert", expect.stringContaining("time")]);
    expect(check?.zones?.check?.map((zone) => workingSelector(zone.selectorSet))).toEqual(["#basket"]);
    const advert = check?.zones?.ignore?.[0]?.selectorSet;
    expect(advert?.properties).toMatchObject({ tagName: "aside", id: "advert", visibleText: "Today only" });
    expect(advert?.properties.bounds).toMatchObject({ width: 1280, height: 250 });
    expect(refusedZoneOf(check!)).toBeUndefined();
    expect(await page.evaluate(() => "__deltaQaBuildSelectorSet" in window)).toBe(false);
  });

  it("makes each element a locator matches one zone; without settings, sends no zone", async () => {
    const page = await shop();
    const vision = await open(page, { id: "shop", name: "Shop", commit: "c1", tag: null, branch: "main", baseBranch: null });

    await vision.check("Lines", { ignore: [page.locator(".line")] });
    await vision.check("Whole");
    await vision.close();

    const [lines, whole] = local().launches[0]?.checks ?? [];
    expect(lines?.zones?.ignore?.map((zone) => zone.selectorSet.properties.visibleText)).toEqual(["Tea", "Cake"]);
    expect(lines?.zones).not.toHaveProperty("check");
    expect(whole).not.toHaveProperty("zones");
  });

  it("fails the check on a zone that designates no element, naming it — nothing sent", async () => {
    const page = await shop();
    const vision = await open(page, { id: "shop", name: "Shop", commit: "c1", tag: null, branch: "main", baseBranch: null });
    const before = local().gate.received.length;

    const failure = vision.check("Basket", { ignore: [page.locator("#advert")], region: page.locator("#gone") });

    await expect(failure).rejects.toThrow(ZoneNotFoundError);
    await expect(failure).rejects.toThrow("The zone to check locator('#gone') designates no element of the page");
    expect(local().gate.received).toHaveLength(before);
  });

  it("with several sizes, builds the selector sets at each size, and names the size where a zone designates nothing", async () => {
    const page = await shop();
    const sizes = [
      { width: 1024, height: 700 },
      { width: 375, height: 667 },
    ];
    const vision = await open(page, { id: "shop", name: "Shop", commit: "c1", tag: null, branch: "main", baseBranch: null, sizes });

    await vision.check("Advert", { ignore: [page.locator("#advert")] });
    const failure = vision.check("Burger", { ignore: [page.locator("#burger")] });

    await expect(failure).rejects.toThrow("The zone to ignore locator('#burger') designates no element of the page at 1024×700");
    const widths = local().launches.map((launch) => launch.checks[0]?.zones?.ignore?.[0]?.selectorSet.properties.bounds.width);
    expect(widths).toEqual([1024, 375]);
    expect(local().launches.map((launch) => launch.checks.length)).toEqual([1, 1]);
    expect(page.viewportSize()).toEqual({ width: 1280, height: 720 });
  });

  it("refuses a zone of a frame, and a setting a check does not know, naming them — nothing sent", async () => {
    const page = await shop();
    const vision = await open(page, { id: "shop", name: "Shop", commit: "c1", tag: null, branch: "main", baseBranch: null });
    const before = local().gate.received.length;

    await expect(vision.check("Framed", { ignore: [page.frameLocator("iframe").locator("#inside")] })).rejects.toThrow(
      "designates an element of a frame",
    );
    const unknown = { ignoreRegions: [page.locator("time")] } as unknown as { ignore: [] };
    await expect(vision.check("Unknown", unknown)).rejects.toThrow("Unknown setting of a check: ignoreRegions");
    expect(local().gate.received).toHaveLength(before);
  });
});
