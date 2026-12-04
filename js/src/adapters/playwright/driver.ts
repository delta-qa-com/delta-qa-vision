import type { ElementHandle, Frame, Locator, Page } from "@playwright/test";
import type { SelectorSet } from "../../core/contract.js";
import type { BrowserName, CdpSession, PageDocument, PageDriver, PageElement, PageFunction, Size, ZoneSets } from "../../core/driver.js";
import { capture } from "../../core/page-script.js";
import { cdpSessionOf, documentReceivedBy, frameOf as treeFrameOf, resizeAndWait, TreePageDriver } from "../frame-tree.js";

/** What designates the elements of a zone in a Playwright test: a locator, or the handle of one element. */
export type ZoneElements = Locator | ElementHandle;

/** The driver of each page: one per page, so that what the core keeps of a page (the types its browser used) stays with it. */
const DRIVERS = new WeakMap<Page, PageDriver>();

/**
 * The page of a Playwright test as the core takes it: Playwright evaluates in each frame, a frame of
 * another origin included, and opens a session of Chromium's protocol on the page (`newCDPSession`).
 */
export function playwrightDriver(page: Page): PageDriver {
  let driver = DRIVERS.get(page);
  if (driver === undefined) {
    driver = new PlaywrightDriver(page);
    DRIVERS.set(page, driver);
  }
  return driver;
}

/** A function of the page as Playwright sends it: its source, which carries the capture script. */
function sent<A extends unknown[], R>(fn: PageFunction): (...args: A) => R {
  return new Function(...fn.params, fn.body) as (...args: A) => R;
}

class PlaywrightDriver extends TreePageDriver<Page, Frame> implements PageDriver {
  readonly framework = "Playwright";

  async browser(): Promise<BrowserName> {
    const browser = this.page.context().browser();
    if (browser === null) {
      // A persistent context has no browser object: its pages tell their engine by their user agent.
      const userAgent = await this.page.evaluate(() => navigator.userAgent);
      return { chromium: /\b(Chrome|Chromium|HeadlessChrome|Edg)\//.test(userAgent) && !/Firefox\//.test(userAgent), name: userAgent };
    }
    const type = browser.browserType().name();
    return { chromium: type === "chromium", name: `${type} ${browser.version()}` };
  }

  evaluate<R>(document: PageDocument, fn: PageFunction, args: readonly unknown[]): Promise<R> {
    return frameOf(document).evaluate(sent<[readonly unknown[]], R>(fn), args) as Promise<R>;
  }

  async hostOf(document: PageDocument): Promise<PageElement> {
    return frameOf(document).frameElement();
  }

  evaluateOn<R>(element: PageElement, fn: PageFunction, args: readonly unknown[]): Promise<R> {
    return (element as ElementHandle).evaluate(sent<[Element, readonly unknown[]], R>(fn), args) as Promise<R>;
  }

  async release(element: PageElement): Promise<void> {
    await (element as ElementHandle).dispose();
  }

  async documentReceived(document: PageDocument): Promise<void> {
    const frame = frameOf(document);
    await documentReceivedBy(frame, () => frame.waitForLoadState("domcontentloaded"));
  }

  async documentLoaded(document: PageDocument): Promise<void> {
    const frame = frameOf(document);
    await documentReceivedBy(frame, () => frame.waitForLoadState("load"));
  }

  async openCdp(): Promise<CdpSession> {
    return cdpSessionOf(await this.page.context().newCDPSession(this.page));
  }

  async viewport(): Promise<Size | null> {
    return this.page.viewportSize();
  }

  async resize(size: Size): Promise<void> {
    await resizeAndWait(this.page.viewportSize(), size, (fn) => this.page.evaluateHandle(fn), () => this.page.setViewportSize(size));
  }

  async zoneSelectorSets(zone: unknown, kind: "ignore" | "check", fn: PageFunction): Promise<ZoneSets> {
    const designated = zone as ZoneElements;
    const described = String(designated);
    if (!isHandle(designated)) {
      if (designated.page() !== this.page) {
        throw new TypeError(`The zone to ${kind} ${described} is a locator of another page: designate the zones on the page of the test`);
      }
      const sets = (await designated.evaluateAll(sent<[Element[]], (SelectorSet | null)[]>(onElements(fn)))) as (SelectorSet | null)[];
      return { described, sets };
    }
    const frame = await designated.ownerFrame();
    if (frame !== null && frame.page() !== this.page) {
      throw new TypeError(`The zone to ${kind} ${described} is an element of another page: designate the zones on the page of the test`);
    }
    if (frame === null) {
      return { described, sets: [] };
    }
    const [connected] = (await frame.evaluate(sent<[readonly unknown[]], boolean[]>(capture("connected")), [[designated]])) as boolean[];
    if (connected !== true) {
      return { described, sets: [] };
    }
    const sets = (await frame.evaluate(sent<[readonly unknown[]], (SelectorSet | null)[]>(fn), [[designated]])) as (SelectorSet | null)[];
    return { described, sets };
  }

  isPageChanging(error: unknown): boolean {
    return (
      error instanceof Error &&
      ["Execution context was destroyed", "Frame was detached", "Object doesn't exist"].some((marker) => error.message.includes(marker))
    );
  }

  isClosed(error: unknown): boolean {
    return error instanceof Error && (error.name === "TargetClosedError" || error.message.includes("Target page, context or browser has been closed"));
  }
}

/** `fn`, whose only argument is the list of elements, as `evaluateAll` calls it: the elements first. */
function onElements(fn: PageFunction): PageFunction {
  return { params: ["elements"], body: `return (function (${fn.params.join(", ")}) {\n${fn.body}\n})([elements]);` };
}

function frameOf(document: PageDocument): Frame {
  return treeFrameOf<Frame>(document);
}

function isHandle(designated: ZoneElements): designated is ElementHandle {
  return typeof (designated as ElementHandle).asElement === "function";
}
