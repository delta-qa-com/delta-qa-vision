import type { SelectorSet } from "../../core/contract.js";
import type { BrowserName, CdpSession, PageDocument, PageDriver, PageElement, PageFunction, Size, ZoneSets } from "../../core/driver.js";
import { capture } from "../../core/page-script.js";
import { cdpSessionOf, documentReceivedBy, frameOf as treeFrameOf, resizeAndWait, TreePageDriver } from "../frame-tree.js";

/*
 * The parts of Puppeteer the adapter uses, written as shapes: the package names neither `puppeteer`
 * nor `puppeteer-core`, so that a test installs the one it chose, at its version.
 */

/** A function Puppeteer sends to the page, whatever its parameters: what its own signatures accept. */
type PageFn = (...args: any[]) => any;

/** An element of a Puppeteer page held by the test: `page.$(…)`, `page.waitForSelector(…)`. */
export interface PuppeteerElementHandle {
  evaluate(fn: PageFn, ...args: any[]): Promise<unknown>;
  dispose(): Promise<void>;
  asElement(): unknown;
}

/** A frame of a Puppeteer page. */
export interface PuppeteerFrame {
  url(): string;
  parentFrame(): PuppeteerFrame | null;
  evaluate(fn: PageFn, ...args: any[]): Promise<unknown>;
  frameElement(): Promise<PuppeteerElementHandle | null>;
  waitForFunction(fn: PageFn, options?: { timeout?: number; polling?: "raf" | "mutation" | number }): Promise<unknown>;
}

/** A page of Puppeteer, the one a test drives. */
export interface PuppeteerPage {
  url(): string;
  title(): Promise<string>;
  mainFrame(): PuppeteerFrame;
  frames(): PuppeteerFrame[];
  browser(): { version(): Promise<string> };
  viewport(): { width: number; height: number } | null;
  /** `null` takes the emulation off: the page takes the size of its window again. */
  setViewport(viewport: { width: number; height: number; deviceScaleFactor?: number; isMobile?: boolean; hasTouch?: boolean; isLandscape?: boolean } | null): Promise<void>;
  evaluateHandle(fn: PageFn): Promise<{ evaluate(fn: PageFn): Promise<unknown>; dispose(): Promise<void> }>;
  $$(selector: string): Promise<PuppeteerElementHandle[]>;
  createCDPSession(): Promise<{ send(method: any, params?: any): Promise<unknown>; detach(): Promise<void> }>;
  getDefaultNavigationTimeout(): number;
}

/** What designates the elements of a zone in a Puppeteer test: a CSS selector of the page, or the handle of one element. */
export type PuppeteerZone = string | PuppeteerElementHandle;

const DRIVERS = new WeakMap<PuppeteerPage, PageDriver>();

/**
 * The page of a Puppeteer test as the core takes it: Puppeteer evaluates in each frame, a frame of
 * another origin included, and opens a session of Chromium's protocol on the page (`createCDPSession`).
 */
export function puppeteerDriver(page: PuppeteerPage, options: { readonly framework?: string; readonly cdpRoot?: string } = {}): PageDriver {
  let driver = DRIVERS.get(page);
  if (driver === undefined) {
    driver = new PuppeteerDriver(page, options.framework ?? "Puppeteer", options.cdpRoot);
    DRIVERS.set(page, driver);
  }
  return driver;
}

/** Whether a value designates a zone of a Puppeteer test: a selector that is not empty, or an element handle. */
export function isPuppeteerZone(value: unknown): value is PuppeteerZone {
  return (typeof value === "string" && value !== "") || (typeof value === "object" && value !== null && typeof (value as PuppeteerElementHandle).asElement === "function");
}

/** A function of the page as Puppeteer sends it: its source, which carries the capture script. */
function sent(fn: PageFunction): PageFn {
  return new Function(...fn.params, fn.body) as PageFn;
}

/**
 * `fn`, whose arguments are the list of elements and whether the document is the top one of the page
 * under test, called with the elements one by one: Puppeteer passes a handle as an argument of its
 * own, and evaluates a zone in its top document.
 */
function onElements(fn: PageFunction): PageFunction {
  return { params: ["...elements"], body: `return (function (${fn.params.join(", ")}) {\n${fn.body}\n})([elements, true]);` };
}

class PuppeteerDriver extends TreePageDriver<PuppeteerPage, PuppeteerFrame> implements PageDriver {
  constructor(
    page: PuppeteerPage,
    readonly framework: string,
    /** The window of the page under test, for Chromium's protocol: absent, the page's own. */
    readonly cdpRoot?: string,
  ) {
    super(page);
  }

  async browser(): Promise<BrowserName> {
    // "HeadlessChrome/158.0.…", "Chrome/…", "Edg/…" — or "firefox/135.0" under WebDriver BiDi.
    const version = await this.page.browser().version();
    return { chromium: !/firefox/i.test(version), name: version };
  }

  async evaluate<R>(document: PageDocument, fn: PageFunction, args: readonly unknown[]): Promise<R> {
    return (await frameOf(document).evaluate(sent(fn), args)) as R;
  }

  async hostOf(document: PageDocument): Promise<PageElement> {
    const element = await frameOf(document).frameElement();
    if (element === null) {
      throw new Error(`Frame was detached: the frame ${document.url} has no tag in its parent any more`);
    }
    return element;
  }

  async evaluateOn<R>(element: PageElement, fn: PageFunction, args: readonly unknown[]): Promise<R> {
    return (await (element as PuppeteerElementHandle).evaluate(sent(fn), args)) as R;
  }

  async release(element: PageElement): Promise<void> {
    await (element as PuppeteerElementHandle).dispose();
  }

  async documentReceived(received: PageDocument): Promise<void> {
    const frame = frameOf(received);
    // `interactive`: the document is parsed, its DOMContentLoaded comes.
    await documentReceivedBy(frame, () =>
      frame.waitForFunction(() => document.readyState !== "loading", { timeout: this.page.getDefaultNavigationTimeout(), polling: 50 }),
    );
  }

  async documentLoaded(loaded: PageDocument): Promise<void> {
    const frame = frameOf(loaded);
    // `complete`: the document and the files it loads are in, its load event comes.
    await documentReceivedBy(frame, () =>
      frame.waitForFunction(() => document.readyState === "complete", { timeout: this.page.getDefaultNavigationTimeout(), polling: 50 }),
    );
  }

  async openCdp(): Promise<CdpSession> {
    return cdpSessionOf(await this.page.createCDPSession());
  }

  async viewport(): Promise<Size | null> {
    const viewport = this.page.viewport();
    if (viewport !== null) {
      return { width: viewport.width, height: viewport.height };
    }
    // No emulated viewport (`defaultViewport: null`, a browser of a test runner): the size of the window.
    return (await this.page.mainFrame().evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))) as Size;
  }

  async resize(size: Size): Promise<void> {
    const emulated = this.page.viewport();
    const current = await this.viewport();
    // A page without an emulated viewport gets back its window by taking the emulation off.
    this.#windowSize ??= emulated === null ? current ?? undefined : undefined;
    const back = this.#windowSize !== undefined && this.#windowSize.width === size.width && this.#windowSize.height === size.height;
    await resizeAndWait(current, size, (fn) => this.page.evaluateHandle(fn), async () => {
      await this.page.setViewport(back ? null : { ...(emulated ?? {}), width: size.width, height: size.height });
      if (back) {
        this.#windowSize = undefined;
      }
    });
  }

  /** The size of the window of a page without an emulated viewport, before its first resize. */
  #windowSize: Size | undefined;

  async zoneSelectorSets(zone: unknown, _kind: "ignore" | "check", fn: PageFunction): Promise<ZoneSets> {
    const top = this.page.mainFrame();
    if (typeof zone === "string") {
      const described = `selector ${JSON.stringify(zone)}`;
      const elements = await this.page.$$(zone);
      try {
        const sets = elements.length === 0 ? [] : ((await top.evaluate(sent(onElements(fn)), ...elements)) as (SelectorSet | null)[]);
        return { described, sets };
      } finally {
        await Promise.all(elements.map((element) => element.dispose()));
      }
    }
    const handle = zone as PuppeteerElementHandle;
    const described = `element ${String(handle)}`;
    const [connected] = (await top.evaluate(sent(onElements(capture("connected"))), handle)) as boolean[];
    if (connected !== true) {
      return { described, sets: [] };
    }
    return { described, sets: (await top.evaluate(sent(onElements(fn)), handle)) as (SelectorSet | null)[] };
  }

  isPageChanging(error: unknown): boolean {
    return (
      error instanceof Error &&
      ["Execution context was destroyed", "detached Frame", "Node is detached", "Cannot find context with specified id", "Frame was detached"].some((marker) =>
        error.message.includes(marker),
      )
    );
  }

  isClosed(error: unknown): boolean {
    return (
      error instanceof Error &&
      (error.name === "TargetCloseError" || ["Target closed", "Session closed", "Connection closed"].some((marker) => error.message.includes(marker)))
    );
  }
}

function frameOf(document: PageDocument): PuppeteerFrame {
  return treeFrameOf<PuppeteerFrame>(document);
}
