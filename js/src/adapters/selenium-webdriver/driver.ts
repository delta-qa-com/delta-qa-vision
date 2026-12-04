import type { SelectorSet } from "../../core/contract.js";
import type { BrowserName, CdpSession, PageDocument, PageDriver, PageElement, PageFunction, Size, ZoneSets } from "../../core/driver.js";
import { withCleanup } from "../../core/cleanup.js";
import { DocumentStillReceivingError } from "../../core/errors.js";
import { capture } from "../../core/page-script.js";
import { RESIZE_TIMEOUT_MS, resizeTimedOut } from "../../core/resize.js";

/*
 * The parts of selenium-webdriver the adapter uses, written as shapes: the package names no
 * `selenium-webdriver`, so that a test installs the one it chose, at its version. The other Selenium
 * SDKs (Java, Python, .NET, PHP, Ruby) play the same steps through their own client.
 */

/** An element of the page held by the test: `driver.findElement(…)`. */
export interface SeleniumWebElement {
  getId(): Promise<string>;
}

/** What designates elements for `findElements`: `By.css("…")`, `By.xpath("…")`. */
export interface SeleniumLocator {
  readonly using: string;
  readonly value: string;
}

/** A WebDriver of selenium-webdriver on Chrome, Chromium or Edge (`chrome.Driver`, `edge.Driver`). */
export interface SeleniumDriver {
  executeScript(script: string, ...args: unknown[]): Promise<unknown>;
  findElements(locator: SeleniumLocator): Promise<SeleniumWebElement[]>;
  switchTo(): { defaultContent(): Promise<void>; frame(id: SeleniumWebElement | number | null): Promise<void> };
  getCapabilities(): Promise<{ getBrowserName(): string | undefined; getBrowserVersion(): string | undefined }>;
  getCurrentUrl(): Promise<string>;
  getTitle(): Promise<string>;
  manage(): { getTimeouts(): Promise<{ pageLoad?: number }> };
  /** Chromium's protocol on the page (`chromium.Driver`): absent on another browser or a bare remote driver. */
  sendAndGetDevToolsCommand?(command: string, params: object): Promise<unknown>;
}

/** What designates the elements of a zone in a selenium-webdriver test: a CSS selector, a `By`, or one element. */
export type SeleniumZone = string | SeleniumLocator | SeleniumWebElement;

/**
 * A document of the page by its way from the top: the rank of each frame tag among the frame tags of
 * its parent document, its open shadow roots included, in document order.
 */
interface SeleniumDocument extends PageDocument {
  readonly path: readonly number[];
}

/** A frame tag held: its parent document's way, and its element there. */
interface SeleniumHost {
  readonly parent: readonly number[];
  readonly element: SeleniumWebElement;
}

const DRIVERS = new WeakMap<SeleniumDriver, PageDriver>();

/**
 * The page of a selenium-webdriver test as the core takes it. WebDriver evaluates in one document at a
 * time: the adapter switches to a frame by its tag, a frame of another origin included, and comes back
 * to the top document after each call — where the test must be when it checks. Chromium's protocol is
 * the one of ChromeDriver (`sendAndGetDevToolsCommand`), on the page's target.
 */
export function seleniumDriver(driver: SeleniumDriver, framework = "selenium-webdriver"): PageDriver {
  let adapted = DRIVERS.get(driver);
  if (adapted === undefined) {
    adapted = new SeleniumPageDriver(driver, framework);
    DRIVERS.set(driver, adapted);
  }
  return adapted;
}

/** Whether a value designates a zone of a selenium-webdriver test. */
export function isSeleniumZone(value: unknown): value is SeleniumZone {
  if (typeof value === "string") {
    return value !== "";
  }
  return (
    typeof value === "object" &&
    value !== null &&
    (typeof (value as SeleniumWebElement).getId === "function" || (typeof (value as SeleniumLocator).using === "string" && typeof (value as SeleniumLocator).value === "string"))
  );
}

/** The frame tags of the document, its open shadow roots included, in document order. */
const FRAME_TAGS = `const tags = [];
const walk = (root) => {
  for (const element of root.querySelectorAll("*")) {
    if (element.localName === "iframe" || element.localName === "frame") tags.push(element);
    if (element.shadowRoot) walk(element.shadowRoot);
  }
};
walk(document);
return tags;`;

/** A function of the page called by WebDriver: its source, then the arguments of `executeScript`. */
function script(fn: PageFunction, arity: number): string {
  const args = Array.from({ length: arity }, (_, index) => `arguments[${index}]`).join(", ");
  return `return (function (${fn.params.join(", ")}) {\n${fn.body}\n}).call(null, ${args});`;
}

/** The attribute ChromeDriver writes on a frame tag it switches into, to find its frame again. */
const DRIVER_MARK = "cd_frame_id_";

/** Listens for the page's next `resize` event: the listener raises the flag {@link RESIZED} reads. */
const WATCH_RESIZE = `const watch = { resized: false };
watch.listener = () => { watch.resized = true; };
window.addEventListener("resize", watch.listener, { once: true });
window.__deltaQaResize = watch;`;

/** Whether the page received its `resize` event since {@link WATCH_RESIZE}. */
const RESIZED = "return window.__deltaQaResize?.resized === true";

/** Takes the listener of {@link WATCH_RESIZE} off the page, and its flag. */
const STOP_WATCHING_RESIZE = `const watch = window.__deltaQaResize;
if (watch !== undefined) {
  window.removeEventListener("resize", watch.listener);
  delete window.__deltaQaResize;
}`;

/** The Chromium family, as WebDriver names its browsers. */
const CHROMIUM = /^(chrome|chromium|msedge|microsoftedge|chrome-headless-shell)$/i;

class SeleniumPageDriver implements PageDriver {
  /** The size of the page before the first resize: given back by clearing the emulation. */
  #natural: Size | undefined;

  constructor(
    private readonly driver: SeleniumDriver,
    /** The test framework that drives WebDriver, named by an error: `selenium-webdriver`, `WebdriverIO`. */
    readonly framework: string,
  ) {}

  async browser(): Promise<BrowserName> {
    const capabilities = await this.driver.getCapabilities();
    const name = capabilities.getBrowserName() ?? "an unknown browser";
    return { chromium: CHROMIUM.test(name), name: `${name} ${capabilities.getBrowserVersion() ?? ""}`.trim() };
  }

  async url(): Promise<string> {
    return this.driver.getCurrentUrl();
  }

  title(): Promise<string> {
    return this.driver.getTitle();
  }

  async documents(): Promise<PageDocument[]> {
    await this.#requireTop();
    const documents: SeleniumDocument[] = [{ url: String(await this.driver.executeScript("return document.URL")), depth: 0, path: [] }];
    const walk = async (path: readonly number[]): Promise<void> => {
      const tags = (await this.#within(path, () => this.driver.executeScript(FRAME_TAGS))) as SeleniumWebElement[];
      for (let rank = 0; rank < tags.length; rank++) {
        const child = [...path, rank];
        let url: string;
        try {
          url = String(await this.#within(child, () => this.driver.executeScript("return document.URL")));
        } catch (error) {
          if (this.isPageChanging(error)) {
            continue;
          }
          throw error;
        }
        documents.push({ url, depth: child.length, path: child });
        await walk(child);
      }
    };
    await walk([]);
    return documents;
  }

  async evaluate<R>(document: PageDocument, fn: PageFunction, args: readonly unknown[]): Promise<R> {
    return (await this.#within(pathOf(document), () => this.driver.executeScript(script(fn, 1), args))) as R;
  }

  async hostOf(document: PageDocument): Promise<PageElement> {
    const path = pathOf(document);
    const parent = path.slice(0, -1);
    const tags = (await this.#within(parent, () => this.driver.executeScript(FRAME_TAGS))) as SeleniumWebElement[];
    const element = tags[path[path.length - 1] as number];
    if (element === undefined) {
      throw new Error(`Frame was detached: the frame ${document.url} has no tag in its parent any more`);
    }
    const host: SeleniumHost = { parent, element };
    return host;
  }

  async evaluateOn<R>(element: PageElement, fn: PageFunction, args: readonly unknown[]): Promise<R> {
    const host = element as SeleniumHost;
    return (await this.#within(host.parent, () => this.driver.executeScript(script(fn, 2), host.element, args))) as R;
  }

  async release(): Promise<void> {
    // WebDriver holds no handle to let go: an element is its reference, freed with its document.
  }

  async documentReceived(document: PageDocument): Promise<void> {
    // `interactive`: the document is parsed, its DOMContentLoaded comes.
    await this.#readyState(document, (state) => state !== "loading");
  }

  async documentLoaded(document: PageDocument): Promise<void> {
    // `complete`: the document and the files it loads are in, its load event comes.
    await this.#readyState(document, (state) => state === "complete");
  }

  /** Reads the `readyState` of `document` until `reached`, within the page load timeout of the test. */
  async #readyState(document: PageDocument, reached: (state: unknown) => boolean): Promise<void> {
    const timeout = (await this.driver.manage().getTimeouts()).pageLoad ?? 300_000;
    const deadline = Date.now() + timeout;
    for (;;) {
      const state = await this.#within(pathOf(document), () => this.driver.executeScript("return document.readyState"));
      if (reached(state)) {
        return;
      }
      if (Date.now() > deadline) {
        throw new DocumentStillReceivingError(document.url, `still loading after the page load timeout of ${timeout} ms`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  async openCdp(): Promise<CdpSession> {
    const send = this.driver.sendAndGetDevToolsCommand;
    if (typeof send !== "function") {
      throw new Error(
        "This WebDriver gives no access to Chromium's protocol (sendAndGetDevToolsCommand): Delta-QA Vision takes the page through it — " +
          "drive Chrome, Chromium or Edge with their own driver (selenium-webdriver/chrome, selenium-webdriver/edge)",
      );
    }
    return {
      send: async (method, params) => send.call(this.driver, method, params ?? {}),
      close: async () => {},
    };
  }

  async viewport(): Promise<Size | null> {
    const [width, height] = (await this.driver.executeScript("return [window.innerWidth, window.innerHeight]")) as [number, number];
    return { width, height };
  }

  /**
   * Resizes the page by Chromium's emulation, then waits for its `resize` event, at most
   * {@link RESIZE_TIMEOUT_MS}. The wait polls a flag the page's listener raises: WebDriver runs one
   * command at a time, and a script still waiting in the page would hold back the one that takes the
   * listener off.
   *
   * Postcondition, on every path: the listener is off the page.
   *
   * @throws Error naming the size when the page received no `resize` event in time
   */
  async resize(size: Size): Promise<void> {
    const current = await this.viewport();
    if (current !== null && current.width === size.width && current.height === size.height) {
      return;
    }
    this.#natural ??= current ?? undefined;
    const session = await this.openCdp();
    await this.driver.executeScript(WATCH_RESIZE);
    await withCleanup(
      async () => {
        if (this.#natural !== undefined && this.#natural.width === size.width && this.#natural.height === size.height) {
          // Back to the size the page had: the emulation is taken off, the window shows the page again.
          await session.send("Emulation.clearDeviceMetricsOverride");
          this.#natural = undefined;
        } else {
          // The size of the page itself, not of the window: what Playwright and Puppeteer set too.
          await session.send("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: false });
        }
        const deadline = Date.now() + RESIZE_TIMEOUT_MS;
        while ((await this.driver.executeScript(RESIZED)) !== true) {
          if (Date.now() > deadline) {
            throw resizeTimedOut(size, RESIZE_TIMEOUT_MS);
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      },
      async () => {
        await this.driver.executeScript(STOP_WATCHING_RESIZE);
      },
    );
  }

  async zoneSelectorSets(zone: unknown, _kind: "ignore" | "check", fn: PageFunction): Promise<ZoneSets> {
    await this.#requireTop();
    let described: string;
    let elements: SeleniumWebElement[];
    if (typeof zone === "string" || isLocator(zone)) {
      const locator: SeleniumLocator = typeof zone === "string" ? { using: "css selector", value: zone } : zone;
      described = `${locator.using} ${JSON.stringify(locator.value)}`;
      elements = await this.driver.findElements(locator);
    } else {
      const element = zone as SeleniumWebElement;
      described = `element ${await element.getId()}`;
      try {
        const [connected] = (await this.driver.executeScript(script(capture("connected"), 1), [[element]])) as boolean[];
        elements = connected === true ? [element] : [];
      } catch (error) {
        if (this.isPageChanging(error)) {
          return { described, sets: [] };
        }
        throw error;
      }
    }
    if (elements.length === 0) {
      return { described, sets: [] };
    }
    return { described, sets: (await this.driver.executeScript(script(fn, 1), [elements])) as (SelectorSet | null)[] };
  }

  isPageChanging(error: unknown): boolean {
    return (
      error instanceof Error &&
      (["StaleElementReferenceError", "NoSuchFrameError", "DetachedShadowRootError"].includes(error.name) ||
        ["stale element", "no such frame", "Execution context was destroyed", "frame was detached"].some((marker) => error.message.toLowerCase().includes(marker.toLowerCase())))
    );
  }

  isClosed(error: unknown): boolean {
    return error instanceof Error && (error.name === "NoSuchSessionError" || /invalid session id|session deleted|no such window/i.test(error.message));
  }

  /**
   * Runs `call` in the document at `path`, then comes back to the top document and takes off the mark
   * ChromeDriver leaves on each frame tag it switched into (`cd_frame_id_`): the page is the one the
   * test left, and its HTML the one every adapter sends.
   */
  async #within<R>(path: readonly number[], call: () => Promise<R>): Promise<R> {
    let reached = 0;
    try {
      reached = await this.#switchTo(path);
      return await call();
    } finally {
      if (path.length > 0) {
        await this.driver.switchTo().defaultContent();
        // The deepest mark first: reaching a parent marks again the tags above it, taken off after.
        for (let level = reached - 1; level >= 0; level--) {
          await this.#switchTo(path.slice(0, level));
          await this.driver.executeScript(`${FRAME_TAGS.replace("return tags;", "")}
tags[arguments[0]]?.removeAttribute("${DRIVER_MARK}");`, path[level]);
          await this.driver.switchTo().defaultContent();
        }
      }
    }
  }

  /** Switches into the document at `path`, frame tag by frame tag; returns how many frames it went into. */
  async #switchTo(path: readonly number[]): Promise<number> {
    let reached = 0;
    for (const rank of path) {
      const tags = (await this.driver.executeScript(FRAME_TAGS)) as SeleniumWebElement[];
      const tag = tags[rank];
      if (tag === undefined) {
        throw Object.assign(new Error("no such frame: the frame tag left the page"), { name: "NoSuchFrameError" });
      }
      await this.driver.switchTo().frame(tag);
      reached++;
    }
    return reached;
  }

  /** The test checks from the top document: the adapter could not give a frame back, which WebDriver does not name. */
  async #requireTop(): Promise<void> {
    if ((await this.driver.executeScript("return window === window.top")) !== true) {
      throw new Error(
        "The test is in a frame (driver.switchTo().frame): check from the top document — driver.switchTo().defaultContent() — " +
          "Delta-QA takes the whole page, its frames written in",
      );
    }
  }
}

function pathOf(document: PageDocument): readonly number[] {
  return (document as SeleniumDocument).path;
}

function isLocator(value: unknown): value is SeleniumLocator {
  return typeof value === "object" && value !== null && typeof (value as SeleniumLocator).using === "string" && typeof (value as SeleniumLocator).value === "string";
}
