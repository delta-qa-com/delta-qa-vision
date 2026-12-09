import { readFileSync } from "node:fs";
import { playwrightDriver } from "../../src/adapters/playwright/driver.js";
import { chromium, type Browser, type Page } from "@playwright/test";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { SendCheckRequest } from "../../src/core/contract.js";
import { VisionGate } from "../../src/core/gate.js";
import { PageNavigatedError } from "../../src/core/errors.js";
import { sendCheck as sendCheckOf, takePage } from "../../src/core/check.js";
import { takeSnapshot } from "../../src/core/snapshot.js";
import { routes, startGate, type LocalGate } from "../gate-server.js";
import { startSite, type LocalSite } from "../page-server.js";


/**
 * A check sends the page as the test sees it: a real Chromium, driven by Playwright,
 * on a local site; the page goes to a local gate. The site holds what the HTML does not say — fields
 * filled, a canvas drawn (with its fallback for a browser without scripts), a block scrolled, a web
 * component, a frame of the same origin and one of another, a rule a script inserted.
 */
const WITNESS = (otherOrigin: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Witness</title><style id="dynamic"></style></head><body>
  <input id="name"><input id="agree" type="checkbox">
  <select id="size"><option>S</option><option>M</option></select>
  <textarea id="note"></textarea>
  <canvas id="chart" width="120" height="60"><p id="fallback">Your browser does not support the canvas element.</p></canvas>
  <div id="carousel" style="width:200px;height:40px;overflow-x:auto;white-space:nowrap"><span style="display:inline-block;width:600px">slides</span></div>
  <price-tag id="price"></price-tag>
  <iframe id="same" src="/same-frame" width="300" height="80"></iframe>
  <iframe id="other" src="${otherOrigin}/other-frame" width="300" height="80"></iframe>
  <script>
    customElements.define("price-tag", class extends HTMLElement {
      constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = "<b>42 EUR</b>"; }
    });
    const pen = document.getElementById("chart").getContext("2d");
    pen.fillStyle = "#c00"; pen.fillRect(0, 0, 120, 60);
    document.getElementById("dynamic").sheet.insertRule("#name { color: rgb(1, 2, 3); }");
  </script>
</body></html>`;
const SAME_FRAME = `<!doctype html><html><head></head><body><input id="inner"></body></html>`;
const OTHER_FRAME = `<!doctype html><html><head></head><body><p id="paid">Paid by card</p></body></html>`;
/** A login of another origin whose page mirrors the typing into the value attribute, as a controlled field does. */
const LOGIN_FRAME = `<!doctype html><html><head></head><body><input id="pw" type="password">
  <script>document.getElementById("pw").addEventListener("input", (event) => event.target.setAttribute("value", event.target.value));</script>
</body></html>`;
const LOGIN = (otherOrigin: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Login</title></head><body>
  <iframe id="login" src="${otherOrigin}/login-frame" width="300" height="80"></iframe>
</body></html>`;

/** A frame of another origin whose web component a CSS-in-JS library styles, as Emotion does in production. */
const STYLED_COMPONENT_FRAME = `<!doctype html><html><head></head><body><price-tag></price-tag><p class="t">Total</p>
  <script>
    document.querySelector("price-tag").attachShadow({ mode: "open" }).innerHTML = "<b>" + ["99", "EUR"].join(" ") + "</b>";
    const tag = document.createElement("style");
    document.head.appendChild(tag);
    tag.sheet.insertRule(".t { color: rgb(4, 5, 6); }");
  </script>
</body></html>`;
const STYLED_COMPONENT = (otherOrigin: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Shop</title></head><body>
  <iframe id="shop" src="${otherOrigin}/styled-component-frame" width="300" height="80"></iframe>
</body></html>`;

let browser: Browser;
let site: LocalSite;
let otherSite: LocalSite;
let gate: LocalGate | undefined;

beforeAll(async () => {
  browser = await chromium.launch();
  site = await startSite();
  otherSite = await startSite();
  site.pages.set("/witness", WITNESS(otherSite.url));
  site.pages.set("/same-frame", SAME_FRAME);
  otherSite.pages.set("/other-frame", OTHER_FRAME);
  site.pages.set("/login", LOGIN(otherSite.url));
  otherSite.pages.set("/login-frame", LOGIN_FRAME);
  site.pages.set("/styled-component", STYLED_COMPONENT(otherSite.url));
  otherSite.pages.set("/styled-component-frame", STYLED_COMPONENT_FRAME);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await site?.close();
  await otherSite?.close();
});

afterEach(async () => {
  await gate?.close();
  gate = undefined;
});

/** The witness page, as a test leaves it after its gestures. */
async function witnessAfterGestures(): Promise<Page> {
  const page = await browser.newPage();
  await page.goto(`${site.url}/witness`);
  await page.frameLocator("#other").locator("#paid").waitFor();
  await page.fill("#name", "Ada");
  await page.check("#agree");
  await page.selectOption("#size", "M");
  await page.fill("#note", "Leave at the door");
  await page.frameLocator("#same").locator("#inner").fill("inside");
  await page.locator("#carousel").evaluate((block) => block.scrollTo({ left: 150, behavior: "instant" }));
  return page;
}

/** Sends one check of the witness page to a local gate, and returns what the gate received. */
async function sendCheck(page: Page): Promise<SendCheckRequest> {
  const answer = { checkId: "chk-1", isNew: true, comparisonUrl: "https://app.delta-qa.example/comparisons/chk-1" };
  gate = await startGate(routes({ "POST /api/vision/v1/checks": () => ({ status: 201, body: answer }) }));
  const gateOf = VisionGate.fromEnvironment({ DELTAQA_API_KEY: "dqa_test", DELTAQA_SERVER_URL: gate.url });
  const box = {
    testKey: "witness",
    testName: "Witness",
    commit: "a1b2c3d",
    branch: "main",
    environment: { browser: "CHROMIUM", width: 1280, height: 720, language: "en-US", timezone: "UTC", colorScheme: "LIGHT" },
  } as const;
  const sent = await sendCheckOf(gateOf, box, await takePage(playwrightDriver(page)), "Cart");
  expect(sent).toEqual({ ...answer, unreadableCanvases: [], unreachableResources: [] });
  return gate.received[0]?.body as SendCheckRequest;
}

describe("a check sends the page as the test sees it", () => {
  it("the HTML leaves with the notes of the capture script, the shadow roots, the frames written in, and the sheets its scripts changed", async () => {
    const page = await witnessAfterGestures();

    const check = await sendCheck(page);

    expect(check).toMatchObject({ name: "Cart", url: `${site.url}/witness`, title: "Witness", resources: [] });
    const html = check.html;
    expect(html).toMatch(/^<!DOCTYPE html><html lang="en" data-deltaqa-defined="price-tag">/);
    expect(html).toMatch(/<input id="name" value="Ada">/);
    expect(html).toMatch(/<input id="agree" type="checkbox" checked=""[ >]/);
    // The last gesture left the pointer on the box: the hover chain is noted, the page shown as the browser showed it.
    expect(html).toMatch(/<input id="agree" [^>]*data-deltaqa-hover=""/);
    expect(html).toContain('<option selected="">M</option>');
    expect(html).toContain('<textarea id="note">Leave at the door</textarea>');
    expect(html).toMatch(/<canvas id="chart" width="120" height="60" [^>]*style="background-image: url\(&quot;data:image\/png;base64,[^"]+&quot;\), none !important; background-clip: content-box, border-box !important;/);
    expect(html).toMatch(/<canvas id="chart" [^>]*data-deltaqa-canvas=""/);
    expect(html).toContain('data-deltaqa-scroll-left="150"');
    expect(html).toContain('<price-tag id="price"><template shadowrootmode="open"><b>42 EUR</b></template></price-tag>');
    expect(html).toMatch(/<iframe id="same" width="300" height="80" srcdoc="[^"]*<input id=&quot;inner&quot; value=&quot;inside&quot;[ >]/);
    expect(html).toContain(`<base href=&quot;${otherSite.url}/other-frame&quot;>`);
    expect(html).toContain("Paid by card");
    expect(html.match(/data-deltaqa-frame-inlined=""/g)).toHaveLength(2);
    expect(html).not.toContain("data-deltaqa-inline-tmp");
    expect(html).not.toContain('src="/same-frame"');
    expect(html).toContain('<style id="dynamic">#name { color: rgb(1, 2, 3); }</style>');
    expect(html).not.toContain("data-deltaqa-style-tmp");
    expect(check.engineStyles).toBe("");
    await page.close();
  });

  it("the live page is the one the test left: no note, no mark, no frame navigated", async () => {
    const page = await witnessAfterGestures();
    const before = await page.evaluate(() => document.documentElement.outerHTML);
    const framesBefore = page.frames().map((frame) => frame.url());

    await sendCheck(page);

    expect(await page.evaluate(() => document.documentElement.outerHTML)).toBe(before);
    expect(page.frames().map((frame) => frame.url())).toEqual(framesBefore);
    expect(await page.locator("#name").inputValue()).toBe("Ada");
    expect(await page.frameLocator("#same").locator("#inner").inputValue()).toBe("inside");
    await page.close();
  });

  it("a password typed in a frame of another origin, which its page mirrors in its value attribute, leaves as one dot per character, and the live frame keeps what its page wrote", async () => {
    const page = await browser.newPage();
    await page.goto(`${site.url}/login`);
    const field = page.frameLocator("#login").locator("#pw");
    await field.fill("Frame-pw-1");
    expect(await field.getAttribute("value"), "premise: the page mirrors the typing").toBe("Frame-pw-1");

    const check = await sendCheck(page);

    expect(check.html).not.toContain("Frame-pw-1");
    expect(check.html).toContain("<input id=&quot;pw&quot; type=&quot;password&quot; value=&quot;••••••••••&quot; data-deltaqa-focus=&quot;visible&quot;>");
    expect(await field.getAttribute("value"), "the notes of the frame are erased").toBe("Frame-pw-1");
    await page.close();
  });

  it("a frame of another origin leaves with the inside of its web components and the rules a CSS-in-JS library inserted in it", async () => {
    const page = await browser.newPage();
    await page.goto(`${site.url}/styled-component`);
    await page.frameLocator("#shop").locator("price-tag b").waitFor();

    const check = await sendCheck(page);

    expect(check.html).toContain("<price-tag><template shadowrootmode=&quot;open&quot;><b>99 EUR</b></template></price-tag>");
    expect(check.html).toContain(".t { color: rgb(4, 5, 6); }");
    await page.close();
  });
});

describe("a WebGL canvas without preserveDrawingBuffer — empty once shown: named, its drawing cannot be sent", () => {
  const CANVASES = `<!doctype html><html><head><meta charset="utf-8"></head><body>
    <canvas id="webgl" width="40" height="40"></canvas>
    <canvas id="loop" width="40" height="40"></canvas>
    <canvas id="webgl2" width="40" height="40"></canvas>
    <canvas id="preserved" width="40" height="40"></canvas>
    <canvas id="flat" width="40" height="40"></canvas>
    <canvas id="blank" width="40" height="40"></canvas>
    <script>
      const green = (gl) => { gl.clearColor(0, 0.6, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); };
      green(document.getElementById("webgl").getContext("webgl"));
      const loop = document.getElementById("loop").getContext("webgl");
      (function frame() { green(loop); requestAnimationFrame(frame); })();
      green(document.getElementById("webgl2").getContext("webgl2"));
      green(document.getElementById("preserved").getContext("webgl", { preserveDrawingBuffer: true }));
      const flat = document.getElementById("flat").getContext("2d");
      flat.fillStyle = "rgb(0, 153, 0)";
      flat.fillRect(0, 0, 40, 40);
    </script></body></html>`;

  /** The centre pixel of the drawing noted on a canvas of `html`, read from its data URL in `page`. */
  async function notedPixel(page: Page, html: string, id: string): Promise<string> {
    const noted = new RegExp(`<canvas id="${id}"[^>]*background-image: url\\(&quot;(data:image/png;base64,[^&]+)&quot;\\)`).exec(html);
    if (noted === null) {
      throw new Error(`canvas#${id} not noted`);
    }
    return page.evaluate(async (dataUrl) => {
      const image = new Image();
      image.src = dataUrl;
      await image.decode();
      const reader = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
      reader.drawImage(image, 0, 0);
      return Array.from(reader.getImageData(20, 20, 1, 1).data).join(",");
    }, noted[1] as string);
  }

  it("a drawn WebGL canvas, one redrawn at each frame and a WebGL2 one are named; preserveDrawingBuffer and 2d keep their drawing; no canvas gets a context", async () => {
    site.pages.set("/canvases", CANVASES);
    const page = await browser.newPage();
    await page.goto(`${site.url}/canvases`);
    await page.evaluate(() => new Promise((shown) => requestAnimationFrame(() => requestAnimationFrame(shown))));

    const snapshot = await takeSnapshot(playwrightDriver(page));

    expect(snapshot.unreadableCanvases).toEqual(["canvas#webgl (40x40)", "canvas#loop (40x40)", "canvas#webgl2 (40x40)"]);
    expect(await notedPixel(page, snapshot.html, "preserved")).toBe("0,153,0,255");
    expect(await notedPixel(page, snapshot.html, "flat")).toBe("0,153,0,255");
    // Reading never gave a canvas a context: the blank one still takes the 2D context the page may ask.
    expect(await page.evaluate(() => (document.getElementById("blank") as HTMLCanvasElement).getContext("2d") !== null)).toBe(true);
    await page.close();
  });
});

describe("a page that navigates while the check takes it — its new document loaded and taken again, once", () => {
  const RELOADING = (text: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${text}</title>
    <link rel="stylesheet" href="/reloading.css"></head><body><p id="v">${text}</p></body></html>`;

  /** Reloads the page from inside — as a page does once its service worker controls it — and waits for its new document. */
  async function reloadsItself(page: Page): Promise<void> {
    const arrived = page.waitForEvent("domcontentloaded");
    await page.evaluate(() => {
      setTimeout(() => location.reload());
    });
    await arrived;
  }

  /** The page of `/reloading`, whose sheet answers the check's reading only once the page has reloaded itself at `reloadAt`. */
  async function reloadingPage(reloadAt: (rank: number) => boolean): Promise<Page> {
    site.pages.set("/reloading", RELOADING("before the reload"));
    const page = await browser.newPage();
    site.files.set("/reloading.css", {
      body: "#v { color: rgb(7, 8, 9); }",
      type: "text/css",
      headers: { "Cache-Control": "no-store" },
      // The page loads its sheet (odd ranks), the check reads it again (even ranks).
      before: async (rank) => {
        if (reloadAt(rank)) {
          site.pages.set("/reloading", RELOADING("after the reload"));
          await reloadsItself(page);
        }
      },
    });
    await page.goto(`${site.url}/reloading`);
    return page;
  }

  it("a page that reloads itself during the check leaves as its new document, with the sheet it cites", async () => {
    const page = await reloadingPage((rank) => rank === 2);

    const taken = await takePage(playwrightDriver(page));

    expect(taken.snapshot.html).toContain('<p id="v">after the reload</p>');
    expect(taken.snapshot.title).toBe("after the reload");
    expect(taken.read.resources.map((resource) => resource.url)).toEqual([`${site.url}/reloading.css`]);
    await page.close();
  });

  it("a page replaced again while it is taken again fails the check by name, nothing taken", async () => {
    const page = await reloadingPage((rank) => rank % 2 === 0);

    const failure = takePage(playwrightDriver(page));

    await expect(failure).rejects.toThrow(PageNavigatedError);
    await expect(failure).rejects.toThrow(`The page ${site.url}/reloading navigated while the check took it, and again once its new document was taken`);
    await page.close();
  });
});
