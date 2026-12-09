import { playwrightDriver } from "../../src/adapters/playwright/driver.js";
import { chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { MAX_RESOURCE_BYTES, type CitedResource, type SendCheckRequest } from "../../src/core/contract.js";
import { ResourceTooLargeError, ResourceUnreadableError } from "../../src/core/errors.js";
import { VisionGate } from "../../src/core/gate.js";
import { takePage, type PageCheck, type TakenPage } from "../../src/core/check.js";
import { prepareChecks } from "../../src/core/sizes.js";
import { readResources, sha256Hex, type ReadResource } from "../../src/core/resources.js";
import { startGate, type Answer, type LocalGate, type Received } from "../gate-server.js";
import { startSite, type LocalSite } from "../page-server.js";

/**
 * The resources of a check: a real Chromium, driven by Playwright, on two
 * local sites — the shop, and another origin (a CDN, a frame) — the pages sent to a local gate that
 * stores what it receives, as Delta-QA does.
 */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
/** A valid image of its own bytes: what follows the end of a PNG is not read. */
const png = (name: string) => Buffer.concat([PNG, Buffer.from(name)]);
const SPRITE = '<svg xmlns="http://www.w3.org/2000/svg"><symbol id="cart" viewBox="0 0 1 1"><rect width="1" height="1"/></symbol></svg>';
const CACHED = { "Cache-Control": "max-age=3600" };
const NEVER_STORED = { "Cache-Control": "no-store" };

const SHOP = (other: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Shop</title>
  <link rel="stylesheet" href="/styles/main.css">
  <link rel="icon" href="/favicon.png">
  <link rel="preload" as="font" type="font/woff2" href="/fonts/brand.woff2" crossorigin>
</head><body>
  <img id="logo" src="/img/logo.png">
  <img id="hero" src="/img/hero.png" srcset="/img/hero.png 1x, /img/hero-2x.png 2x">
  <img id="avatar" src="/private/avatar.png">
  <img id="badge" src="${other}/cdn/badge.png">
  <img id="moved" src="/img/moved.png">
  <img id="missing" src="/img/missing.png">
  <svg width="10" height="10"><use href="/icons.svg#cart"></use></svg>
  <video poster="/img/poster.png" src="/media/clip.mp4" width="10" height="10"></video>
  <audio src="/media/sound.mp3"></audio>
  <price-tag></price-tag>
  <iframe id="widget" src="${other}/widget" width="100" height="50"></iframe>
  <script>
    customElements.define("price-tag", class extends HTMLElement {
      constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = '<img src="/img/shadow.png">'; }
    });
  </script>
</body></html>`;

let browser: Browser;
let shop: LocalSite;
let other: LocalSite;
let gate: LocalGate | undefined;
const contexts: BrowserContext[] = [];

beforeAll(async () => {
  browser = await chromium.launch();
  shop = await startSite();
  other = await startSite();
  shop.pages.set("/shop", SHOP(other.url));
  shop.files.set("/styles/main.css", { type: "text/css; charset=utf-8", body: "body { margin: 0; color: #222; }", headers: CACHED });
  shop.files.set("/favicon.png", { type: "image/png", body: png("favicon"), headers: CACHED });
  shop.files.set("/fonts/brand.woff2", { type: "font/woff2", body: Buffer.from("not really a font"), headers: CACHED });
  shop.files.set("/img/logo.png", { type: "image/png", body: png("logo"), headers: CACHED });
  shop.files.set("/img/hero.png", { type: "image/png", body: png("hero"), headers: CACHED });
  shop.files.set("/img/hero-2x.png", { type: "image/png", body: png("hero-2x"), headers: CACHED });
  shop.files.set("/private/avatar.png", { type: "image/png", body: png("avatar"), headers: NEVER_STORED, needsCookie: "session=ada" });
  shop.files.set("/img/moved.png", { status: 302, body: "", headers: { Location: `${other.url}/cdn/moved.png` } });
  shop.files.set("/icons.svg", { type: "image/svg+xml", body: SPRITE, headers: CACHED });
  shop.files.set("/img/poster.png", { type: "image/png", body: png("poster"), headers: CACHED });
  shop.files.set("/img/shadow.png", { type: "image/png", body: png("shadow"), headers: CACHED });
  shop.files.set("/media/clip.mp4", { type: "video/mp4", body: Buffer.from("not really a video") });
  shop.files.set("/media/sound.mp3", { type: "audio/mpeg", body: Buffer.from("not really a sound") });
  other.files.set("/cdn/badge.png", { type: "image/png", body: png("badge"), headers: NEVER_STORED });
  other.files.set("/cdn/moved.png", { type: "image/png", body: png("moved"), headers: NEVER_STORED });
  other.files.set("/cdn/inframe.png", { type: "image/png", body: png("inframe"), headers: NEVER_STORED });
  other.pages.set("/widget", '<!doctype html><html><body><img src="/cdn/inframe.png"></body></html>');
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await shop?.close();
  await other?.close();
});

afterEach(async () => {
  await Promise.all(contexts.splice(0).map((context) => context.close()));
  await gate?.close();
  gate = undefined;
  shop.requests.length = 0;
  other.requests.length = 0;
});

/** A page of a new context, signed in to the shop (`session=ada`). */
async function signedInPage(): Promise<Page> {
  const context = await browser.newContext();
  contexts.push(context);
  await context.addCookies([{ name: "session", value: "ada", url: shop.url }]);
  return context.newPage();
}

/** The shop page, loaded: every image, the frame's included. */
async function shopPage(page: Page, path = "/shop"): Promise<Page> {
  await page.goto(`${shop.url}${path}`, { waitUntil: "load" });
  return page;
}

/**
 * A gate that stores the resources it receives, as Delta-QA does: it answers the hashes it lacks,
 * recomputes the hash of a resource received and refuses a check citing a hash it does not hold.
 */
async function storingGate(stored: Map<string, Buffer> = new Map()): Promise<LocalGate> {
  let checks = 0;
  return startGate((request: Received): Answer => {
    const path = request.path.replace("/api/vision/v1", "");
    if (request.method === "POST" && path === "/resources/missing") {
      return { status: 200, body: { sha256: (request.body as { sha256: string[] }).sha256.filter((hash) => !stored.has(hash)) } };
    }
    if (request.method === "PUT" && path.startsWith("/resources/")) {
      const hash = path.slice("/resources/".length);
      if (sha256Hex(request.bytes) !== hash) {
        return { status: 400, body: { code: "RESOURCE_HASH_MISMATCH", message: "", params: {}, ticket: "t-1" } };
      }
      stored.set(hash, request.bytes);
      return { status: 201 };
    }
    if (request.method === "POST" && path === "/checks") {
      const unknown = (request.body as SendCheckRequest).resources.filter((resource) => !stored.has(resource.sha256));
      if (unknown.length > 0) {
        return { status: 400, body: { code: "RESOURCE_MISSING", message: "", params: { resources: unknown.map((r) => r.sha256) }, ticket: "t-2" } };
      }
      checks++;
      return { status: 201, body: { checkId: `chk-${checks}`, isNew: checks === 1, comparisonUrl: `https://app.delta-qa.example/comparisons/chk-${checks}` } };
    }
    throw new Error(`Unexpected request: ${request.method} ${request.path}`);
  });
}

/** Sends one check of the page, alone, at its own size: what the core sends for a Vision test. */
async function checkPage(local: LocalGate, page: Page, name: string): Promise<PageCheck & { sentResources: number }> {
  const driver = playwrightDriver(page);
  const checks = await prepareChecks(VisionGate.fromEnvironment({ DELTAQA_API_KEY: "dqa_test", DELTAQA_SERVER_URL: local.url }), driver, {
    testKey: "shop",
    testName: "Shop",
    commit: "a1b2c3d",
    branch: "main",
  });
  const sent = await checks.check(driver, name);
  return { ...(sent.checks[0] as PageCheck), sentResources: sent.sentResources };
}

/** The requests the gate received, as `METHOD path`, the hash of a resource shown as `{sha256}`. */
function calls(local: LocalGate): string[] {
  return local.received.map((request) => `${request.method} ${request.path.replace(/\/resources\/[0-9a-f]{64}$/, "/resources/{sha256}")}`);
}

function checkOf(local: LocalGate): SendCheckRequest {
  const check = local.received.find((request) => request.path.endsWith("/checks"));
  if (!check) {
    throw new Error("no check received");
  }
  return check.body as SendCheckRequest;
}

const byUrl = (resources: readonly CitedResource[]) => [...resources].sort((a, b) => a.url.localeCompare(b.url));

describe("the resources of a check — read from the page, sent once", () => {
  it("cites what the DOM cites, in every frame and shadow root — never video nor sound, nor what the site did not serve", async () => {
    const page = await shopPage(await signedInPage());

    const { resources: read } = await readResources(playwrightDriver(page), "");

    const sha = (bytes: Buffer | string) => sha256Hex(Buffer.from(bytes));
    expect(read.map(({ url, status, contentType, sha256 }) => ({ url, status, contentType, sha256 })).sort((a, b) => a.url.localeCompare(b.url))).toEqual(
      [
        { url: `${shop.url}/favicon.png`, status: 200, contentType: "image/png", sha256: sha(png("favicon")) },
        { url: `${shop.url}/fonts/brand.woff2`, status: 200, contentType: "font/woff2", sha256: sha("not really a font") },
        { url: `${shop.url}/icons.svg`, status: 200, contentType: "image/svg+xml", sha256: sha(SPRITE) },
        { url: `${shop.url}/img/hero.png`, status: 200, contentType: "image/png", sha256: sha(png("hero")) },
        { url: `${shop.url}/img/logo.png`, status: 200, contentType: "image/png", sha256: sha(png("logo")) },
        { url: `${shop.url}/img/moved.png`, status: 200, contentType: "image/png", sha256: sha(png("moved")) },
        { url: `${shop.url}/img/poster.png`, status: 200, contentType: "image/png", sha256: sha(png("poster")) },
        { url: `${shop.url}/img/shadow.png`, status: 200, contentType: "image/png", sha256: sha(png("shadow")) },
        { url: `${shop.url}/private/avatar.png`, status: 200, contentType: "image/png", sha256: sha(png("avatar")) },
        { url: `${shop.url}/styles/main.css`, status: 200, contentType: "text/css", sha256: sha("body { margin: 0; color: #222; }") },
        { url: `${other.url}/cdn/badge.png`, status: 200, contentType: "image/png", sha256: sha(png("badge")) },
        { url: `${other.url}/cdn/inframe.png`, status: 200, contentType: "image/png", sha256: sha(png("inframe")) },
      ].sort((a, b) => a.url.localeCompare(b.url)),
    );
    expect(shop.requests.filter((request) => request.path.startsWith("/media/") && request.headers["sec-fetch-dest"] === undefined)).toEqual([]);
    expect(shop.requests.filter((request) => request.path.startsWith("/media/") && request.headers["sec-fetch-dest"] === "empty")).toEqual([]);
  });

  it("a page with an AMD loader (RequireJS: window.define.amd) still has the candidates of its deferred images cited, and its define is never called", async () => {
    for (const file of ["amd-1x.png", "amd-2x.png"]) shop.files.set(`/img/${file}`, { type: "image/png", body: png(file) });
    shop.pages.set("/amd", '<!doctype html><html><head><script>window.defineCalls = 0; window.define = function () { window.defineCalls++; }; define.amd = {};</script></head>'
      + '<body><div style="height: 10000px"></div><img loading="lazy" srcset="/img/amd-1x.png 1x, /img/amd-2x.png 2x" width="10" height="10"></body></html>');
    const page = await shopPage(await signedInPage(), "/amd");

    const { resources } = await readResources(playwrightDriver(page), "");

    expect(resources.map((resource) => resource.url)).toEqual([`${shop.url}/img/amd-1x.png`, `${shop.url}/img/amd-2x.png`]);
    expect(await page.evaluate(() => (window as unknown as { defineCalls: number }).defineCalls)).toBe(0);
  });

  it("reads an image or a font the browser shows from its copy: the site is not asked again — of the page's origin, of another, redirected, in a frame", async () => {
    const page = await shopPage(await signedInPage());
    shop.requests.length = 0;
    other.requests.length = 0;

    await readResources(playwrightDriver(page), "");

    for (const path of ["/img/logo.png", "/private/avatar.png", "/img/shadow.png", "/fonts/brand.woff2", "/img/moved.png"]) {
      expect(shop.requests.filter((request) => request.path === path), path).toEqual([]);
    }
    for (const path of ["/cdn/badge.png", "/cdn/moved.png", "/cdn/inframe.png"]) {
      expect(other.requests.filter((request) => request.path === path), path).toEqual([]);
    }
  });

  it("reads a sheet of the page's origin from the page: the browser's cache, the page's cookies", async () => {
    shop.files.set("/styles/cached.css", { type: "text/css", body: ".cached { color: red }", headers: CACHED });
    shop.files.set("/private/theme.css", { type: "text/css", body: ".private { color: red }", headers: NEVER_STORED, needsCookie: "session=ada" });
    shop.pages.set("/own-sheets", '<!doctype html><html><head><link rel="stylesheet" href="/styles/cached.css"><link rel="stylesheet" href="/private/theme.css"></head><body>x</body></html>');
    const page = await shopPage(await signedInPage(), "/own-sheets");
    const loadedByThePage = shop.requests.filter((request) => request.path === "/styles/cached.css").length;

    const { resources } = await readResources(playwrightDriver(page), "");

    expect(resources.map((resource) => resource.url).sort()).toEqual([`${shop.url}/private/theme.css`, `${shop.url}/styles/cached.css`]);
    // Cached by the browser: the page's fetch asks the site nothing more.
    expect(shop.requests.filter((request) => request.path === "/styles/cached.css")).toHaveLength(loadedByThePage);
    // Never stored: the page's fetch asks again, with the page's cookie.
    const theme = shop.requests.filter((request) => request.path === "/private/theme.css").at(-1);
    expect(theme?.headers).toMatchObject({ "sec-fetch-dest": "empty", "sec-fetch-site": "same-origin", cookie: "session=ada" });
  });

  it("reads a sheet of another origin, or redirected to one, by the SDK's request, and a frame's own sheet from the frame", async () => {
    shop.files.set("/styles/moved.css", { status: 302, body: "", headers: { Location: `${other.url}/cdn/moved.css` } });
    other.files.set("/cdn/moved.css", { type: "text/css", body: ".moved { color: red }", headers: NEVER_STORED });
    other.files.set("/cdn/frame.css", { type: "text/css", body: ".framed { color: red }", headers: NEVER_STORED });
    other.pages.set("/sheet-widget", '<!doctype html><html><head><link rel="stylesheet" href="/cdn/frame.css"></head><body>w</body></html>');
    shop.pages.set(
      "/far-sheets",
      `<!doctype html><html><head><link rel="stylesheet" href="/styles/moved.css"></head><body><iframe src="${other.url}/sheet-widget"></iframe></body></html>`,
    );
    const page = await shopPage(await signedInPage(), "/far-sheets");
    other.requests.length = 0;

    await readResources(playwrightDriver(page), "");

    const moved = other.requests.filter((request) => request.path === "/cdn/moved.css");
    expect(moved).toHaveLength(1);
    expect(moved[0]?.headers["sec-fetch-dest"]).toBeUndefined(); // redirected to another origin: the SDK follows it
    const inFrame = other.requests.filter((request) => request.path === "/cdn/frame.css");
    expect(inFrame).toHaveLength(1);
    expect(inFrame[0]?.headers).toMatchObject({ "sec-fetch-dest": "empty", "sec-fetch-site": "same-origin" }); // the frame's own fetch
  });

  it("reads a file of another origin as the browser would ask for it: the cookie the browser holds for it, its user agent, the Referer of its default policy", async () => {
    other.files.set("/cdn/members.css", { type: "text/css", body: ".members { color: red }", headers: NEVER_STORED, needsCookie: "member=yes" });
    shop.pages.set("/members", `<!doctype html><html><head><link rel="stylesheet" href="${other.url}/cdn/members.css"></head><body>m</body></html>`);
    const page = await signedInPage();
    await page.context().addCookies([{ name: "member", value: "yes", url: other.url, httpOnly: true }]);
    await shopPage(page, "/members");
    other.requests.length = 0;

    const { resources } = await readResources(playwrightDriver(page), "");

    expect(resources.map((resource) => resource.url)).toContain(`${other.url}/cdn/members.css`);
    const asked = other.requests.filter((request) => request.path === "/cdn/members.css");
    expect(asked).toHaveLength(1);
    expect(asked[0]?.headers).toMatchObject({
      // Both sites are on 127.0.0.1: a cookie belongs to a host, never to a port — the shop's comes too,
      // as the browser sends it; by name at the same path.
      cookie: "member=yes; session=ada",
      "user-agent": await page.evaluate(() => navigator.userAgent),
      referer: `${shop.url}/`,
    });
  });

  it("declares every hash in one request, sends only the missing ones one by one, then the check, which cites hashes only", async () => {
    const page = await shopPage(await signedInPage());
    const held = new Map([[sha256Hex(png("logo")), png("logo")]]);
    gate = await storingGate(held);

    const sent = await checkPage(gate, page, "Shop");

    const declared = (gate.received.find((request) => request.path.endsWith("/resources/missing"))?.body as { sha256: string[] }).sha256;
    expect(declared).toHaveLength(12);
    expect(new Set(declared).size).toBe(12);
    expect(calls(gate)).toEqual([
      "POST /api/vision/v1/resources/missing",
      ...Array<string>(11).fill("PUT /api/vision/v1/resources/{sha256}"),
      "POST /api/vision/v1/checks",
    ]);
    const puts = gate.received.filter((request) => request.method === "PUT");
    expect(puts.map((request) => request.path.split("/").at(-1))).toEqual(declared.filter((hash) => hash !== sha256Hex(png("logo"))));
    for (const put of puts) {
      expect(sha256Hex(put.bytes)).toBe(put.path.split("/").at(-1));
      expect(put.headers["content-type"]).toMatch(/^(image\/(png|svg\+xml)|font\/woff2|text\/css)$/);
    }
    const check = checkOf(gate);
    expect(check.resources).toHaveLength(12);
    for (const resource of check.resources) {
      expect(Object.keys(resource).sort()).toEqual(["contentType", "method", "requestBodyHash", "sha256", "status", "url"]);
      expect(resource).toMatchObject({ method: "GET", requestBodyHash: "", status: 200 });
      expect(declared).toContain(resource.sha256);
    }
    expect(sent).toMatchObject({ checkId: "chk-1", sentResources: 11 });
  });

  it("at the second run, site unchanged, no resource leaves again: only the HTML and the hashes", async () => {
    gate = await storingGate();
    const first = await checkPage(gate, await shopPage(await signedInPage()), "Shop");
    const firstCheck = checkOf(gate);
    gate.received.length = 0;

    const second = await checkPage(gate, await shopPage(await signedInPage()), "Shop");

    expect(first.sentResources).toBe(12);
    expect(calls(gate)).toEqual([
      "POST /api/vision/v1/resources/missing",
      "POST /api/vision/v1/checks",
    ]);
    expect(second.sentResources).toBe(0);
    expect(byUrl(checkOf(gate).resources)).toEqual(byUrl(firstCheck.resources));
  });

  it("preparing the checks before or after page.goto changes nothing: no listening to the network", async () => {
    gate = await storingGate();
    const before = await signedInPage();
    const driver = playwrightDriver(before);
    const preparedFirst = await prepareChecks(VisionGate.fromEnvironment({ DELTAQA_API_KEY: "dqa_test", DELTAQA_SERVER_URL: gate.url }), driver, {
      testKey: "shop",
      testName: "Shop",
      commit: "a1b2c3d",
      branch: "main",
    });
    await shopPage(before);
    await preparedFirst.check(driver, "Shop");
    const openedBefore = checkOf(gate);
    gate.received.length = 0;

    const after = await shopPage(await signedInPage());
    await checkPage(gate, after, "Shop");

    expect(byUrl(checkOf(gate).resources)).toEqual(byUrl(openedBefore.resources));
  });

  it("a file served without a type leaves with the type the browser used; without any, it is cited without a type and its bytes sent untyped", async () => {
    shop.files.set("/img/untyped.png", { body: png("untyped") });
    shop.files.set("/styles/untyped.css", { type: "text/css", body: ".never-shown { background: url(/img/untyped-unused.png) }" });
    shop.files.set("/img/untyped-unused.png", { body: png("untyped-unused") });
    shop.pages.set("/untyped", '<!doctype html><html><head><link rel="stylesheet" href="/styles/untyped.css"></head><body><img src="/img/untyped.png"></body></html>');
    gate = await storingGate();
    const page = await shopPage(await signedInPage(), "/untyped");

    await checkPage(gate, page, "Untyped");

    const cited = new Map(checkOf(gate).resources.map((resource) => [resource.url, resource.contentType]));
    expect(cited.get(`${shop.url}/img/untyped.png`)).toBe("image/png"); // what Chromium's resource tree says it used
    // The browser never loaded it: cited without a type — Delta-QA types it by its extension.
    expect(cited.has(`${shop.url}/img/untyped-unused.png`)).toBe(true);
    expect(cited.get(`${shop.url}/img/untyped-unused.png`)).toBeUndefined();
    expect(checkOf(gate).resources.find((resource) => resource.url === `${shop.url}/img/untyped-unused.png`)).not.toHaveProperty("contentType");
    const puts = gate.received.filter((request) => request.method === "PUT").map((request) => request.headers["content-type"]);
    expect(puts).toEqual(expect.arrayContaining(["image/png", "application/octet-stream", "text/css"]));
    // The page's fetch took the image out of Chromium's resource tree: a second check of the page keeps its type.
    const again = await readResources(playwrightDriver(page), "");
    expect(again.resources.find((resource) => resource.url === `${shop.url}/img/untyped.png`)?.contentType).toBe("image/png");
  });

  it("a file no answer comes for — a dead domain, a refused connection — is neither sent nor cited, and named", async () => {
    const closed = await startSite();
    await closed.close();
    shop.pages.set(
      "/unreachable",
      `<!doctype html><html><body><img src="${closed.url}/gone.png"><img src="http://delta-qa-dead-domain.invalid/gone.png"><img src="/img/logo.png"></body></html>`,
    );
    gate = await storingGate();
    const page = await shopPage(await signedInPage(), "/unreachable");

    const sent = await checkPage(gate, page, "Unreachable");

    expect([...sent.unreachableResources].sort()).toEqual([`${closed.url}/gone.png`, "http://delta-qa-dead-domain.invalid/gone.png"].sort());
    expect(checkOf(gate).resources.map((resource) => resource.url)).toEqual([`${shop.url}/img/logo.png`]);
    expect(sent.sentResources).toBe(1);
  });
});

describe("an image the page shows — sent as the browser holds it, never as a second request brings it", () => {
  /** A page of the shop showing one image, loaded, and the image's natural width as the browser shows it. */
  async function showing(page: Page, path: string, src: string): Promise<number> {
    shop.pages.set(path, `<!doctype html><html><body><img id="shown" src="${src}"></body></html>`);
    await shopPage(page, path);
    return page.locator("#shown").evaluate((image: HTMLImageElement) => image.naturalWidth);
  }

  const shaOf = (read: readonly ReadResource[], url: string) => read.find((resource) => resource.url === url)?.sha256;

  it("an image of a site that refuses a request without a Referer (hotlinking) is cited with its bytes, the site not asked again", async () => {
    other.files.set("/cdn/hotlink.png", { type: "image/png", body: png("hotlink"), headers: NEVER_STORED, needsReferer: true });
    const page = await signedInPage();
    expect(await showing(page, "/hotlink", `${other.url}/cdn/hotlink.png`)).toBe(1);
    other.requests.length = 0;

    const read = await readResources(playwrightDriver(page), "");

    expect(shaOf(read.resources, `${other.url}/cdn/hotlink.png`)).toBe(sha256Hex(png("hotlink")));
    expect(read.unreachable).toEqual([]);
    expect(other.requests.filter((request) => request.path === "/cdn/hotlink.png")).toEqual([]);
  });

  it("witness: an image of a site that serves without a Referer is cited with its bytes", async () => {
    other.files.set("/cdn/open.png", { type: "image/png", body: png("open"), headers: NEVER_STORED });
    const page = await signedInPage();
    expect(await showing(page, "/open", `${other.url}/cdn/open.png`)).toBe(1);

    const read = await readResources(playwrightDriver(page), "");

    expect(shaOf(read.resources, `${other.url}/cdn/open.png`)).toBe(sha256Hex(png("open")));
    expect(read.unreachable).toEqual([]);
  });

  it("an image a site served once, never stored, then refused (503), is cited with the bytes the browser received", async () => {
    other.files.set("/cdn/once.png", { type: "image/png", body: png("once"), headers: NEVER_STORED, thenStatus: 503 });
    shop.files.set("/img/once.png", { type: "image/png", body: png("once-here"), headers: NEVER_STORED, thenStatus: 503 });
    const page = await signedInPage();
    shop.pages.set("/once", `<!doctype html><html><body><img id="there" src="${other.url}/cdn/once.png"><img id="here" src="/img/once.png"></body></html>`);
    await shopPage(page, "/once");
    expect(await page.evaluate(() => Array.from(document.images, (image) => image.naturalWidth))).toEqual([1, 1]);

    const read = await readResources(playwrightDriver(page), "");

    expect(shaOf(read.resources, `${other.url}/cdn/once.png`)).toBe(sha256Hex(png("once")));
    expect(shaOf(read.resources, `${shop.url}/img/once.png`)).toBe(sha256Hex(png("once-here")));
    expect(read.unreachable).toEqual([]);
  });

  it("an image a test serves by page.route, of a host that does not exist, is cited with the bytes the route served — never named unreachable", async () => {
    const page = await signedInPage();
    await page.route("http://cdn.delta-qa.invalid/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: png("routed") }));
    expect(await showing(page, "/routed", "http://cdn.delta-qa.invalid/a.png")).toBe(1);

    const read = await readResources(playwrightDriver(page), "");

    expect(shaOf(read.resources, "http://cdn.delta-qa.invalid/a.png")).toBe(sha256Hex(png("routed")));
    expect(read.unreachable).toEqual([]);
  });

  it("an image a test replaces by page.route on a real host is cited with the bytes the page shows, never the server's", async () => {
    other.files.set("/cdn/mocked.png", { type: "image/png", body: png("from-the-server"), headers: NEVER_STORED });
    const page = await signedInPage();
    await page.route(`${other.url}/cdn/mocked.png`, (route) => route.fulfill({ status: 200, contentType: "image/png", body: png("from-the-route") }));
    expect(await showing(page, "/mocked", `${other.url}/cdn/mocked.png`)).toBe(1);

    const read = await readResources(playwrightDriver(page), "");

    expect(shaOf(read.resources, `${other.url}/cdn/mocked.png`)).toBe(sha256Hex(png("from-the-route")));
    expect(read.unreachable).toEqual([]);
  });
});

describe("a document the page is still receiving — the browser's copy waits for it, never past the navigation timeout", () => {
  /** HTML a browser parses and shows before its end. */
  const receiving = (html: string) => `<!doctype html><html><body>${html}<p>${" ".repeat(4096)}`;
  const releases: (() => void)[] = [];
  afterEach(() => releases.splice(0).forEach((release) => release()));

  /** Settles after `ms`, or at the end of the test: the end of a document held open. */
  function heldFor(ms = Number.POSITIVE_INFINITY): Promise<void> {
    return new Promise((resolve) => {
      releases.push(resolve);
      if (Number.isFinite(ms)) {
        setTimeout(resolve, ms);
      }
    });
  }

  /** Reads the page's resources, or fails when the reading still waits after `ms`: a check that never ends. */
  async function readWithin(page: Page, ms: number): Promise<{ read: Awaited<ReturnType<typeof readResources>>; tookMs: number }> {
    const started = Date.now();
    let timer: NodeJS.Timeout | undefined;
    const stillWaiting = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`readResources still waits after ${ms} ms`)), ms);
    });
    try {
      const read = await Promise.race([readResources(playwrightDriver(page), ""), stillWaiting]);
      return { read, tookMs: Date.now() - started };
    } finally {
      clearTimeout(timer);
    }
  }

  async function shown(page: Page): Promise<void> {
    await expect.poll(() => page.locator("#shown").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  }

  it.each([
    ["the main document", "/held/main", "commit"],
    ["the document of a frame of the page", "/held/host", "domcontentloaded"],
    ["the document of a frame added once the page loaded", "/held/late", "load"],
  ] as const)(
    "%s never ends: the check fails within the navigation timeout, naming the frame, never waits without end",
    async (_name, path, waitUntil) => {
      shop.files.set("/held/main", { type: "text/html", body: receiving('<img id="shown" src="/img/logo.png">'), heldOpenUntil: heldFor() });
      shop.files.set("/held/doc", { type: "text/html", body: receiving("<p>still coming"), heldOpenUntil: heldFor() });
      shop.pages.set("/held/host", '<!doctype html><html><body><img id="shown" src="/img/logo.png"><iframe src="/held/doc"></iframe></body></html>');
      shop.pages.set("/held/late", '<!doctype html><html><body><img id="shown" src="/img/logo.png"></body></html>');
      const page = await signedInPage();
      page.setDefaultNavigationTimeout(1_000);
      await page.goto(`${shop.url}${path}`, { waitUntil });
      if (path === "/held/late") {
        await page.evaluate(() => document.body.append(Object.assign(document.createElement("iframe"), { src: "/held/doc" })));
        await expect.poll(() => page.frames().some((frame) => frame.url().endsWith("/held/doc"))).toBe(true);
      }
      await shown(page);
      const held = path === "/held/main" ? `${shop.url}/held/main` : `${shop.url}/held/doc`;

      const reading = readWithin(page, 10_000);

      await expect(reading).rejects.toThrow(ResourceUnreadableError);
      await expect(reading).rejects.toThrow(held);
    },
    20_000,
  );

  it("a frame whose document ends after a while: the check waits for it, then cites the image the page shows, as the browser holds it", async () => {
    shop.files.set("/held/doc", { type: "text/html", body: receiving("<p>coming"), heldOpenUntil: heldFor(1_500) });
    other.files.set("/cdn/while.png", { type: "image/png", body: png("while-from-the-server"), headers: NEVER_STORED });
    shop.pages.set("/held/while", `<!doctype html><html><body><img id="shown" src="${other.url}/cdn/while.png"><iframe src="/held/doc"></iframe></body></html>`);
    const page = await signedInPage();
    await page.route(`${other.url}/cdn/while.png`, (route) => route.fulfill({ status: 200, contentType: "image/png", body: png("while-from-the-route") }));
    await page.goto(`${shop.url}/held/while`, { waitUntil: "domcontentloaded" });
    await shown(page);

    const { read } = await readWithin(page, 10_000);

    expect(read.resources.find((resource) => resource.url === `${other.url}/cdn/while.png`)?.sha256).toBe(sha256Hex(png("while-from-the-route")));
    expect(read.unreachable).toEqual([]);
  }, 20_000);

  it("witness: documents received in full — an async script never served, a frame written and left open — are read at once", async () => {
    shop.files.set("/held/never.js", { type: "text/javascript", body: "", heldOpenUntil: heldFor() });
    shop.pages.set(
      "/held/received",
      '<!doctype html><html><body><img id="shown" src="/img/logo.png"><iframe id="written"></iframe><script async src="/held/never.js"></script>' +
        '<script>const written = document.getElementById("written").contentDocument; written.open(); written.write("<p>written");</script></body></html>',
    );
    const page = await signedInPage();
    await page.goto(`${shop.url}/held/received`, { waitUntil: "domcontentloaded" });
    await shown(page);

    const { read, tookMs } = await readWithin(page, 10_000);

    expect(read.resources.find((resource) => resource.url === `${shop.url}/img/logo.png`)?.sha256).toBe(sha256Hex(png("logo")));
    expect(tookMs).toBeLessThan(2_000);
  }, 20_000);
});

describe("a page whose Content Security Policy refuses its own fetch (connect-src) — its resources still leave", () => {
  /** A page of the shop under `policy`: a sheet, the image it paints, one it never shows, and an image. */
  async function underPolicy(path: string, policy: string): Promise<Page> {
    shop.files.set("/csp/s.css", { type: "text/css", body: "#painted { width: 10px; height: 10px; background: url(painted.png) } .never-shown { background: url(unseen.png) }" });
    for (const name of ["painted", "unseen", "p"]) {
      shop.files.set(`/csp/${name}.png`, { type: "image/png", body: png(`csp-${name}`) });
    }
    shop.pages.set(
      path,
      `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${policy}"><link rel="stylesheet" href="/csp/s.css"></head>` +
        '<body><div id="painted"></div><img id="shown" src="/csp/p.png"></body></html>',
    );
    const page = await shopPage(await signedInPage(), path);
    expect(await page.locator("#shown").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
    expect(await page.locator("#painted").evaluate((block) => getComputedStyle(block).backgroundImage)).toContain("/csp/painted.png");
    return page;
  }

  const every = ["s.css", "painted.png", "unseen.png", "p.png"];

  it.each([
    ["connect-src towards another host only", "default-src 'self'; connect-src https://api.invalid"],
    ["no connect-src, default-src 'none'", "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self'"],
    ["witness: connect-src 'self'", "default-src 'self'; connect-src 'self' https://api.invalid"],
    ["witness: default-src 'self'", "default-src 'self'"],
  ])("%s: the sheet and every image it cites are cited, none named unreachable", async (_name, policy) => {
    const page = await underPolicy("/csp", policy);

    const read = await readResources(playwrightDriver(page), "");

    expect(read.unreachable).toEqual([]);
    expect(read.resources.map((resource) => resource.url).sort()).toEqual(every.map((file) => `${shop.url}/csp/${file}`).sort());
  });
});

describe("a file read outside the page larger than Delta-QA admits — read no further than the limit", () => {
  it.each([
    ["its body without end, without a Content-Length", { type: "image/png", body: png("huge"), endless: true }],
    ["its Content-Length past the limit", { type: "image/png", body: png("huge"), headers: { "Content-Length": String(MAX_RESOURCE_BYTES + 1) }, heldOpenUntil: new Promise(() => {}) }],
  ])("%s: fails the reading, naming it, before the whole body arrives", async (_name, file) => {
    other.files.set("/cdn/huge.png", file);
    shop.pages.set("/huge", `<!doctype html><html><head><style>.never-shown { background: url(${other.url}/cdn/huge.png) }</style></head><body></body></html>`);
    const page = await shopPage(await signedInPage(), "/huge");

    const failure = await readResources(playwrightDriver(page), "").catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ResourceTooLargeError);
    expect(failure).toMatchObject({ url: `${other.url}/cdn/huge.png`, maxBytes: MAX_RESOURCE_BYTES });
    expect((failure as ResourceTooLargeError).bytes).toBeGreaterThan(MAX_RESOURCE_BYTES);
  }, 20_000);
});

describe("a deferred image out of the loaded area — the candidate the browser shows leaves with the page", () => {
  /**
   * The page shown again from what the check sent, and nothing else: its HTML at its address, each
   * resource cited with its bytes, any other address 404, scripts off, at the size of the test. The
   * image is scrolled into view, so that the browser chooses and loads its candidate. Holds that
   * `#shown` decodes there: the candidate it chose was sent. Its natural width says nothing of it: a
   * candidate of 1280w in a slot of 1024 pixels gives a one-pixel image the width 0.8, read as 0. A
   * failure says what each side held: the candidate of the live page, the tag sent, the images sent,
   * and the candidate the page shown again asked for.
   */
  async function expectShownFromWhatWasSent(taken: TakenPage, liveCandidate: string): Promise<void> {
    const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1280, height: 720 } });
    try {
      const page = await context.newPage();
      const cited = new Map(taken.read.resources.map((resource) => [resource.url, resource]));
      await page.route("**/*", (route) => {
        const url = route.request().url();
        if (url === taken.snapshot.url) {
          return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: asDeltaQaReopensIt(taken.snapshot.html) });
        }
        const resource = cited.get(url);
        return resource === undefined
          ? route.fulfill({ status: 404, body: "" })
          : route.fulfill({ status: resource.status, ...(resource.contentType === undefined ? {} : { contentType: resource.contentType }), body: resource.bytes });
      });
      await page.goto(taken.snapshot.url, { waitUntil: "load" });
      const shown = page.locator("#shown");
      await shown.scrollIntoViewIfNeeded();
      try {
        // decode() settles once the image is loaded: it resolves when its bytes are an image, rejects when broken.
        expect(await shown.evaluate((image: HTMLImageElement) => image.decode().then(() => true, () => false))).toBe(true);
      } catch (failure) {
        const asked = await shown.evaluate((image: HTMLImageElement) => ({ currentSrc: image.currentSrc, complete: image.complete }));
        const sent = taken.read.resources.map((resource) => `${resource.url} (${resource.status}, ${resource.bytes.length} bytes)`).filter((url) => url.includes("/lazy/"));
        const tag = /<img[^>]*id="shown"[^>]*>/.exec(taken.snapshot.html)?.[0];
        throw new Error(
          `The image shown again is empty. Live page: ${liveCandidate}. Tag sent: ${tag}. Images sent: ${sent.join(", ")}. ` +
            `Shown again: ${asked.currentSrc}, complete ${asked.complete}.`,
          { cause: failure },
        );
      }
    } finally {
      await context.close();
    }
  }

  /**
   * The page as Delta-QA reopens it: an image whose candidate the capture noted (`data-deltaqa-chosen`)
   * shows that one — its `src`, `srcset` and `sizes` inert, the noted address its `src` —, and the
   * `<source>` of its `<picture>` choose no more (`data-deltaqa-unchosen`).
   */
  function asDeltaQaReopensIt(html: string): string {
    const inert = (tag: string, names: string) => tag.replace(new RegExp(`\\s(${names})=`, "g"), " data-dqa-inert-$1=");
    return html
      .replace(/<img\b[^>]*\sdata-deltaqa-chosen=[^>]*>/g, (tag) => inert(tag, "src|srcset|sizes").replace(" data-deltaqa-chosen=", " src="))
      .replace(/<source\b[^>]*\sdata-deltaqa-unchosen=[^>]*>/g, (tag) => inert(tag, "srcset|sizes"));
  }

  const BELOW = '<div style="height: 5000px"></div>';
  const SRCSET = 'src="/lazy/fallback.png" srcset="/lazy/w320.png 320w, /lazy/w640.png 640w, /lazy/w1280.png 1280w"';
  const PAGES: Record<string, string> = {
    "lazy, srcset, below the fold": `${BELOW}<img id="shown" loading="lazy" ${SRCSET} sizes="320px" width="320" height="200">`,
    "lazy, srcset and sizes=auto (WordPress), below the fold": `${BELOW}<img id="shown" loading="lazy" ${SRCSET} sizes="auto, (max-width: 1024px) 100vw, 1024px" width="320" height="200">`,
    "lazy, <picture> and its <source>, below the fold": `${BELOW}<picture><source type="image/webp" srcset="/lazy/p.webp"><img id="shown" loading="lazy" src="/lazy/p.png" width="320" height="200"></picture>`,
    // Chosen in the live page by its measured width.
    "lazy, srcset and sizes=auto (WordPress), in the loaded area": `<img id="shown" loading="lazy" ${SRCSET} sizes="auto, (max-width: 1024px) 100vw, 1024px" width="320" height="200">`,
    "witness: lazy, srcset, in the loaded area": `<img id="shown" loading="lazy" ${SRCSET} sizes="320px" width="320" height="200">`,
    "witness: eager, srcset, below the fold": `${BELOW}<img id="shown" ${SRCSET} sizes="320px" width="320" height="200">`,
    "witness: lazy without srcset, below the fold": `${BELOW}<img id="shown" loading="lazy" src="/lazy/w320.png" width="320" height="200">`,
  };

  it.each(Object.keys(PAGES))("%s: the image the browser shows from what was sent was sent", async (name) => {
    for (const file of ["fallback.png", "w320.png", "w640.png", "w1280.png", "p.webp", "p.png"]) {
      shop.files.set(`/lazy/${file}`, { type: file.endsWith(".webp") ? "image/webp" : "image/png", body: png(file), headers: CACHED });
    }
    const path = `/lazy-${Object.keys(PAGES).indexOf(name)}`;
    shop.pages.set(path, `<!doctype html><html><head><meta charset="utf-8"><style>body { margin: 0 }</style></head><body>${PAGES[name]}</body></html>`);
    const page = await signedInPage();
    await page.setViewportSize({ width: 1280, height: 720 });
    await shopPage(page, path);

    const taken = await takePage(playwrightDriver(page));
    const liveCandidate = await page.locator("#shown").evaluate((image: HTMLImageElement) => `${image.currentSrc}, complete ${image.complete}`);

    await expectShownFromWhatWasSent(taken, liveCandidate);
  });
});

/** A GIF of `frames` images, `width` × `height`: the bytes the browser reads. */
function gif(frames: number, width: number, height: number): Buffer {
  const image = [0x2c, 0, 0, 0, 0, width & 0xff, width >> 8, height & 0xff, height >> 8, 0x00, 2, 2, 0x44, 0x01, 0];
  return Buffer.from([
    ...Buffer.from("GIF89a"),
    width & 0xff, width >> 8, height & 0xff, height >> 8, 0x80, 0, 0, // a global table of two colours
    0, 0, 0, 0xff, 0xff, 0xff,
    ...Array.from({ length: frames }, () => image).flat(),
    0x3b,
  ]);
}

/** The still image the capture script sends in place of an animated image, at its size. */
const message = (width: number, height: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
  '<rect width="100%" height="100%" fill="#1a1a1a"/>' +
  '<text x="50%" y="50%" fill="#c8c8c8" font-family="system-ui,-apple-system,sans-serif" font-size="13" font-weight="600" ' +
  'text-anchor="middle" dominant-baseline="middle">Animated image not supported by Delta-QA</text></svg>';

describe("an animated image — frozen before it leaves, so that every check compares the same page", () => {
  it("leaves as the still image at its size, typed SVG, its hash that of the still image; a still image leaves as it is", async () => {
    shop.files.set("/img/spinner.gif", { type: "image/gif", body: gif(2, 30, 20), headers: CACHED });
    shop.files.set("/img/still.gif", { type: "image/gif", body: gif(1, 30, 20), headers: CACHED });
    shop.files.set("/styles/animated.css", { type: "text/css", body: ".banner { background: url(/img/banner.gif) }" });
    shop.files.set("/img/banner.gif", { type: "image/gif", body: gif(3, 300, 50) });
    shop.pages.set(
      "/animated",
      '<!doctype html><html><head><link rel="stylesheet" href="/styles/animated.css"></head>' +
        '<body><img src="/img/spinner.gif"><img src="/img/still.gif"><div class="banner">x</div></body></html>',
    );
    gate = await storingGate();
    const page = await shopPage(await signedInPage(), "/animated");

    await checkPage(gate, page, "Animated");

    const cited = new Map(checkOf(gate).resources.map((resource) => [resource.url, resource]));
    expect(cited.get(`${shop.url}/img/spinner.gif`)).toMatchObject({ contentType: "image/svg+xml", sha256: sha256Hex(Buffer.from(message(30, 20))) });
    expect(cited.get(`${shop.url}/img/banner.gif`)).toMatchObject({ contentType: "image/svg+xml", sha256: sha256Hex(Buffer.from(message(300, 50))) });
    expect(cited.get(`${shop.url}/img/still.gif`)).toMatchObject({ contentType: "image/gif", sha256: sha256Hex(gif(1, 30, 20)) });
    const put = gate.received.find((request) => request.path.endsWith(`/resources/${sha256Hex(Buffer.from(message(30, 20)))}`));
    expect(put?.headers["content-type"]).toBe("image/svg+xml");
    expect(put?.bytes.toString("utf8")).toContain("Animated image not supported by Delta-QA");
  });
});

describe("the CSS a page cites — read from sheet to sheet, by @csstools/css-tokenizer", () => {
  /** The addresses read, in the order found. */
  const urlsOf = (read: readonly ReadResource[]) => read.map((resource) => resource.url);

  it("cites the images of url() in a linked sheet, resolved against the sheet's final address (after its redirections)", async () => {
    shop.files.set("/styles/old.css", { status: 301, body: "", headers: { Location: "/styles/v2/real.css" } });
    shop.files.set("/styles/v2/real.css", { type: "text/css", body: "body { background: url(bg.png) } .a { background-image: url( '../shared/pattern.png' ) }" });
    shop.files.set("/styles/v2/bg.png", { type: "image/png", body: png("bg") });
    shop.files.set("/styles/shared/pattern.png", { type: "image/png", body: png("pattern") });
    shop.pages.set("/redirected-sheet", '<!doctype html><html><head><link rel="stylesheet" href="/styles/old.css"></head><body>x</body></html>');

    const { resources } = await readResources(playwrightDriver(await shopPage(await signedInPage(), "/redirected-sheet")), "");

    expect(urlsOf(resources).sort()).toEqual([`${shop.url}/styles/old.css`, `${shop.url}/styles/shared/pattern.png`, `${shop.url}/styles/v2/bg.png`].sort());
    expect(resources.find((resource) => resource.url.endsWith("/v2/bg.png"))?.sha256).toBe(sha256Hex(png("bg")));
  });

  it("follows @import from sheet to sheet — url() and string forms, with a media or a layer — once each, a cycle included", async () => {
    shop.files.set("/styles/a.css", { type: "text/css", body: '@import url("b.css") layer(base);\n@import \'c.css\' screen and (min-width: 1px);\n.a { background: url(a.png) }' });
    shop.files.set("/styles/b.css", { type: "text/css", body: '@import "a.css";\n@import url(d.css);\n.b { background: url(b.png) }' });
    shop.files.set("/styles/c.css", { type: "text/css", body: ".c { background: url('c.png') }" });
    shop.files.set("/styles/d.css", { type: "text/css", body: ".d { background: url(\"d.png\") }" });
    for (const name of ["a", "b", "c", "d"]) {
      shop.files.set(`/styles/${name}.png`, { type: "image/png", body: png(name) });
    }
    shop.pages.set("/imports", '<!doctype html><html><head><link rel="stylesheet" href="/styles/a.css"></head><body>x</body></html>');
    const page = await shopPage(await signedInPage(), "/imports");
    shop.requests.length = 0;

    const { resources } = await readResources(playwrightDriver(page), "");

    const expected = ["a.css", "b.css", "c.css", "d.css", "a.png", "b.png", "c.png", "d.png"].map((file) => `${shop.url}/styles/${file}`);
    expect(urlsOf(resources).sort()).toEqual(expected.sort());
    for (const sheet of ["a", "b", "c", "d"]) {
      expect(shop.requests.filter((request) => request.path === `/styles/${sheet}.css`).length, sheet).toBeLessThanOrEqual(1);
    }
  });

  it("cites the fonts of @font-face src, every format listed, and nothing of local()", async () => {
    shop.files.set("/styles/fonts.css", {
      type: "text/css",
      body: '@font-face { font-family: Brand; src: local("Brand Pro"), local(BrandPro), url(/fonts/brand-face.woff2) format("woff2"), url("/fonts/brand-face.woff") format("woff"); }',
    });
    shop.files.set("/fonts/brand-face.woff2", { type: "font/woff2", body: Buffer.from("woff2 bytes") });
    shop.files.set("/fonts/brand-face.woff", { type: "font/woff", body: Buffer.from("woff bytes") });
    shop.pages.set("/fonts", '<!doctype html><html><head><link rel="stylesheet" href="/styles/fonts.css"></head><body>x</body></html>');

    const { resources } = await readResources(playwrightDriver(await shopPage(await signedInPage(), "/fonts")), "");

    expect(resources.map(({ url, contentType }) => ({ url, contentType }))).toEqual([
      { url: `${shop.url}/styles/fonts.css`, contentType: "text/css" },
      { url: `${shop.url}/fonts/brand-face.woff2`, contentType: "font/woff2" },
      { url: `${shop.url}/fonts/brand-face.woff`, contentType: "font/woff" },
    ]);
  });

  it("cites every image of image-set() and -webkit-image-set(), url() and string forms", async () => {
    shop.files.set("/styles/sets.css", {
      type: "text/css",
      body:
        '.h { background-image: image-set("/img/set-1x.png" 1x, url(/img/set-2x.png) 2x, "/img/set.avif" type("image/avif")); }\n' +
        ".w { background-image: -webkit-image-set(url('/img/webkit-1x.png') 1x, \"/img/webkit-2x.png\" 2x); }",
    });
    const files = ["set-1x.png", "set-2x.png", "set.avif", "webkit-1x.png", "webkit-2x.png"];
    for (const file of files) {
      shop.files.set(`/img/${file}`, { type: file.endsWith(".avif") ? "image/avif" : "image/png", body: png(file) });
    }
    shop.pages.set("/sets", '<!doctype html><html><head><link rel="stylesheet" href="/styles/sets.css"></head><body>x</body></html>');

    const { resources } = await readResources(playwrightDriver(await shopPage(await signedInPage(), "/sets")), "");

    expect(urlsOf(resources)).toEqual([`${shop.url}/styles/sets.css`, ...files.map((file) => `${shop.url}/img/${file}`)]);
  });

  it("cites url() of a <style>, of a style attribute, of an adopted stylesheet and of engineStyles, against the document's base", async () => {
    for (const file of ["in-style.png", "in-attribute.png", "adopted.png", "engine.png", "shadow-style.png"]) {
      shop.files.set(`/assets/${file}`, { type: "image/png", body: png(file) });
    }
    shop.pages.set(
      "/pages/texts",
      `<!doctype html><html><head><base href="/assets/"><style>.s { background: url(in-style.png) }</style></head><body>
        <div style="background: url('in-attribute.png')">x</div>
        <host-card></host-card>
        <script>
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(".adopted { background: url(adopted.png) }");
          document.adoptedStyleSheets = [sheet];
          customElements.define("host-card", class extends HTMLElement {
            constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = "<style>.in { background: url(shadow-style.png) }</style>"; }
          });
        </script>
      </body></html>`,
    );
    const page = await shopPage(await signedInPage(), "/pages/texts");

    const { resources } = await readResources(playwrightDriver(page), ".e { background: url(engine.png) }");

    expect(urlsOf(resources).sort()).toEqual(
      ["in-style.png", "in-attribute.png", "adopted.png", "engine.png", "shadow-style.png"].map((file) => `${shop.url}/assets/${file}`).sort(),
    );
  });

  it("cites url() of the rules a script inserted in a <style> (CSS-in-JS), which the check's HTML carries in the place of the tag's text", async () => {
    for (const file of ["inserted.png", "inserted-font.woff2", "kept.png"]) {
      shop.files.set(`/assets/${file}`, { type: file.endsWith(".woff2") ? "font/woff2" : "image/png", body: png(file) });
    }
    shop.pages.set(
      "/pages/css-in-js",
      `<!doctype html><html><head><base href="/assets/"><style id="emotion"></style><style>.k { background: url(kept.png) }</style></head><body>
        <div class="e">x</div>
        <script>
          const sheet = document.getElementById("emotion").sheet;
          sheet.insertRule(".e { background: url(inserted.png) }");
          sheet.insertRule('@font-face { font-family: brand; src: url(inserted-font.woff2) format("woff2") }');
        </script>
      </body></html>`,
    );
    const page = await shopPage(await signedInPage(), "/pages/css-in-js");

    const { snapshot, read } = await takePage(playwrightDriver(page));

    expect(snapshot.html).toContain("inserted.png");
    expect(urlsOf(read.resources).sort()).toEqual(
      ["inserted.png", "inserted-font.woff2", "kept.png"].map((file) => `${shop.url}/assets/${file}`).sort(),
    );
  });

  it("reads a sheet of another origin, which the page cannot read, from the bytes Playwright's request brought", async () => {
    other.files.set("/cdn/theme.css", { type: "text/css", body: ".t { background: url(theme-bg.png) } @import url(never-here.css);" });
    other.files.set("/cdn/theme-bg.png", { type: "image/png", body: png("theme-bg") });
    shop.pages.set("/theme", `<!doctype html><html><head><link rel="stylesheet" href="${other.url}/cdn/theme.css"></head><body>x</body></html>`);
    const page = await shopPage(await signedInPage(), "/theme");
    other.requests.length = 0;

    const { resources } = await readResources(playwrightDriver(page), "");

    expect(urlsOf(resources)).toEqual([`${other.url}/cdn/theme.css`, `${other.url}/cdn/theme-bg.png`]);
    const sheet = other.requests.filter((request) => request.path === "/cdn/theme.css");
    expect(sheet).toHaveLength(1);
    expect(sheet[0]?.headers["sec-fetch-dest"]).toBeUndefined(); // Playwright's request, not the page's fetch
  });

  it("cites nothing of a comment, of a string that is not an address, nor of url(data:…), url(#fragment) or @namespace", async () => {
    shop.files.set("/styles/noise.css", {
      type: "text/css",
      body:
        '@namespace svg url(http://www.w3.org/2000/svg);\n' +
        "/* .old { background: url(/img/commented.png) } */\n" +
        '.x::before { content: "/img/string.png"; font-family: "/img/family.png"; }\n' +
        ".x { background: url(data:image/png;base64,iVBORw0KGgo=); filter: url(#blur); mask: url(\"#mask\"); cursor: url(blob:http://x/y), auto; }\n" +
        ".kept { background: url(/img/kept.png) }",
    });
    shop.files.set("/img/kept.png", { type: "image/png", body: png("kept") });
    shop.pages.set("/noise", '<!doctype html><html><head><link rel="stylesheet" href="/styles/noise.css"></head><body>x</body></html>');

    const { resources } = await readResources(playwrightDriver(await shopPage(await signedInPage(), "/noise")), "");

    expect(urlsOf(resources)).toEqual([`${shop.url}/styles/noise.css`, `${shop.url}/img/kept.png`]);
  });

  it("decodes a sheet by its @charset or its BOM before reading it", async () => {
    // "café" in ISO-8859-1 (é = 0xE9), declared by @charset only: read as UTF-8, the address would break.
    shop.files.set("/styles/latin.css", { type: "text/css", body: Buffer.concat([Buffer.from('@charset "iso-8859-1";\n.l { background: url(/img/caf'), Buffer.from([0xe9]), Buffer.from(".png) }")]) });
    // UTF-16LE with its BOM, no charset anywhere.
    shop.files.set("/styles/wide.css", { type: "text/css", body: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(".w { background: url(/img/wide.png) }", "utf16le")]) });
    shop.files.set("/img/caf%C3%A9.png", { type: "image/png", body: png("café") });
    shop.files.set("/img/wide.png", { type: "image/png", body: png("wide") });
    shop.pages.set("/encodings", '<!doctype html><html><head><link rel="stylesheet" href="/styles/latin.css"><link rel="stylesheet" href="/styles/wide.css"></head><body>x</body></html>');

    const { resources } = await readResources(playwrightDriver(await shopPage(await signedInPage(), "/encodings")), "");

    expect(urlsOf(resources).sort()).toEqual([`${shop.url}/styles/latin.css`, `${shop.url}/styles/wide.css`, `${shop.url}/img/caf%C3%A9.png`, `${shop.url}/img/wide.png`].sort());
  });
});
