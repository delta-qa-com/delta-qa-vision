import { afterFailure, withCleanup } from "../../core/cleanup.js";
import type { PageDriver } from "../../core/driver.js";
import { UnsupportedBrowserError } from "../../core/errors.js";
import { connectChrome } from "../puppeteer/connect.js";
import { puppeteerDriver, type PuppeteerFrame, type PuppeteerPage } from "../puppeteer/driver.js";

/*
 * Cypress runs the test in the browser, the page under test in a frame of its own runner page (the
 * AUT frame, `iframe.aut-iframe`). The core runs beside Cypress, in the Node process of its plugin: it
 * connects to the Chrome that Cypress launched, by the port of Chromium's protocol Cypress opened
 * (`--remote-debugging-port`), and takes the AUT frame as the top document, by Puppeteer
 * (`puppeteer-core`, the test's own). Electron, Cypress's default browser, opens no such port.
 */

/** The browser of a Cypress run, as `Cypress.browser` names it. */
export interface CypressBrowser {
  readonly name: string;
  readonly family: string;
  readonly version: string;
}

/** The class of the frame tag that holds the page under test in the runner of Cypress. */
const AUT_FRAME = "aut-iframe";

/** The window of the page under test, from the runner page: what Chromium's protocol evaluates in. */
const AUT_WINDOW = `document.querySelector('iframe.${AUT_FRAME}').contentWindow`;

/**
 * Refuses a browser of a Cypress run that is not Chrome, Chromium or Edge — Electron included: it opens
 * no port of Chromium's protocol to the plugin.
 *
 * @throws UnsupportedBrowserError naming the browser of the run
 */
export function requireCypressBrowser(browser: CypressBrowser): void {
  if (browser.family !== "chromium" || browser.name === "electron") {
    throw new UnsupportedBrowserError(`${browser.name} ${browser.version}${browser.name === "electron" ? " (run Cypress with --browser chrome or --browser edge)" : ""}`);
  }
}

/** A connection to the Chrome of a Cypress run: the page under test as the core takes it, until {@link disconnect}. */
export interface CypressPage {
  readonly driver: PageDriver;
  /** Reads the size of the page under test again: the test may have changed it since (`cy.viewport`). */
  refresh(): Promise<void>;
  disconnect(): Promise<void>;
}

/**
 * Connects to the Chrome of the Cypress run and takes its page under test.
 *
 * @param port the port of Chromium's protocol Cypress opened for the browser (`before:browser:launch`)
 * @throws Error naming what to install when `puppeteer-core` is missing, or when no page is under test
 */
export async function connectCypress(port: number): Promise<CypressPage> {
  const browser = await connectChrome("127.0.0.1", port, "Cypress");
  try {
    const runner = (await browser.pages()).find((page) => page.url().includes("/__/"));
    if (runner === undefined) {
      throw new Error("No runner page of Cypress in its browser: the plugin checks during a run (cypress run, cypress open)");
    }
    const aut = await autFrame(runner);
    const page = await underTest(runner, aut);
    return {
      driver: puppeteerDriver(page, { framework: "Cypress", cdpRoot: AUT_WINDOW }),
      refresh: () => page.refresh(),
      disconnect: () => browser.disconnect(),
    };
  } catch (error) {
    throw await afterFailure(error, () => browser.disconnect());
  }
}

/** The frame of the runner that holds the page under test; each handle of a frame tag read is disposed. */
async function autFrame(runner: PuppeteerPage): Promise<PuppeteerFrame> {
  for (const frame of runner.frames()) {
    const element = await frame.frameElement();
    if (element === null) {
      continue;
    }
    const isAut = await withCleanup(
      async () => (await element.evaluate((tag: Element) => tag.classList.contains("aut-iframe"))) === true,
      () => element.dispose(),
    );
    if (isAut) {
      return frame;
    }
  }
  throw new Error("No page under test in the runner of Cypress: visit a page (cy.visit) before a check");
}

/**
 * The page under test as a page of Puppeteer: its frame is the top document, its frames below it;
 * its size is the size of its frame tag, which Cypress sets (`cy.viewport`) and which a size of a check
 * sets in turn, given back afterwards.
 */
async function underTest(runner: PuppeteerPage, aut: PuppeteerFrame): Promise<PuppeteerPage & { refresh(): Promise<void> }> {
  const size = async () => (await aut.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))) as { width: number; height: number };
  let viewport = await size();
  /** The size the page had before the first size of a check: given back by its style. */
  let natural: { width: number; height: number } | undefined;
  const frame = aut as PuppeteerFrame & Pick<PuppeteerPage, "evaluateHandle" | "$$">;
  return {
    async refresh() {
      viewport = await size();
    },
    url: () => aut.url(),
    title: async () => String(await aut.evaluate(() => document.title)),
    mainFrame: () => aut,
    frames: () => runner.frames().filter((frame) => isWithin(frame, aut)),
    browser: () => runner.browser(),
    viewport: () => viewport,
    async setViewport(given) {
      if (given === null) {
        throw new Error("The page under test of Cypress always has a size: its frame tag's");
      }
      const { width, height } = given;
      // The frame tag sized as Cypress sizes it for cy.viewport; its style given back at the size it had.
      const back = natural !== undefined && natural.width === width && natural.height === height;
      natural ??= viewport;
      await runner.mainFrame().evaluate(
        (selector: string, w: number, h: number, restore: boolean) => {
          const tag = document.querySelector(selector) as HTMLIFrameElement & { __deltaQaStyle?: string };
          if (restore) {
            tag.setAttribute("style", tag.__deltaQaStyle ?? "");
            delete tag.__deltaQaStyle;
          } else {
            tag.__deltaQaStyle ??= tag.getAttribute("style") ?? "";
            tag.style.width = `${w}px`;
            tag.style.height = `${h}px`;
          }
        },
        `iframe.${AUT_FRAME}`,
        width,
        height,
        back,
      );
      if (back) {
        natural = undefined;
      }
      viewport = { width, height };
    },
    evaluateHandle: (fn) => frame.evaluateHandle(fn),
    $$: (selector) => frame.$$(selector),
    createCDPSession: () => runner.createCDPSession(),
    getDefaultNavigationTimeout: () => runner.getDefaultNavigationTimeout(),
  };
}

function isWithin(frame: PuppeteerFrame, ancestor: PuppeteerFrame): boolean {
  for (let current: PuppeteerFrame | null = frame; current !== null; current = current.parentFrame()) {
    if (current === ancestor) {
      return true;
    }
  }
  return false;
}
