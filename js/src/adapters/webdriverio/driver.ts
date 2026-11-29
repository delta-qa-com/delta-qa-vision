import type { PageDriver } from "../../core/driver.js";
import { seleniumDriver, type SeleniumDriver, type SeleniumWebElement } from "../selenium-webdriver/driver.js";

/*
 * WebdriverIO drives the browser by WebDriver, as Selenium does: the adapter gives the browser of
 * WebdriverIO the shape the Selenium adapter reads, so that the steps of a WebDriver are written once.
 * The parts of WebdriverIO it uses are written as shapes: the package names no `webdriverio`.
 */

/** The key under which WebDriver names an element in a script's arguments and answers (W3C WebDriver § 12.1). */
const ELEMENT_KEY = "element-6066-11e4-a52e-4f735466cecf";

/** An element of WebdriverIO, awaited (`await $("#price")`): its WebDriver reference. */
export interface WebdriverioElement {
  readonly elementId: string;
}

/** The browser of a WebdriverIO test, in a classic WebDriver session (`wdio:enforceWebDriverClassic`). */
export interface WebdriverioBrowser {
  /** `true` in a session of WebDriver BiDi, which the adapter refuses. */
  readonly isBidi?: boolean;
  readonly capabilities: { readonly browserName?: string; readonly browserVersion?: string };
  executeScript(script: string, args: unknown[]): Promise<unknown>;
  findElements(using: string, value: string): Promise<object[]>;
  switchFrame(context: unknown): Promise<void>;
  $(selector: unknown): unknown;
  getUrl(): Promise<string>;
  getTitle(): Promise<string>;
  getTimeouts(): Promise<{ pageLoad?: number }>;
  /** Chromium's protocol on the page (ChromeDriver, EdgeDriver). */
  sendCommandAndGetResult(command: string, params: object): Promise<unknown>;
}

/** What designates the elements of a zone in a WebdriverIO test: a CSS selector, or an element (`await $(…)`, or `$(…)` itself). */
export type WebdriverioZone = string | WebdriverioElement | PromiseLike<WebdriverioElement>;

const DRIVERS = new WeakMap<WebdriverioBrowser, PageDriver>();

/**
 * The page of a WebdriverIO test as the core takes it, by the steps of the Selenium adapter, in a
 * classic WebDriver session: WebdriverIO's BiDi session has no frame to switch into and no command
 * of ChromeDriver.
 *
 * @throws Error naming the setting to give, in a session of WebDriver BiDi
 */
export function webdriverioDriver(browser: WebdriverioBrowser): PageDriver {
  if (browser.isBidi === true) {
    throw new Error(
      "Delta-QA Vision takes the page of a WebdriverIO test in a classic WebDriver session: " +
        "give the capability 'wdio:enforceWebDriverClassic': true to the browser of the test",
    );
  }
  let driver = DRIVERS.get(browser);
  if (driver === undefined) {
    driver = withZones(seleniumDriver(asSelenium(browser), "WebdriverIO"));
    DRIVERS.set(browser, driver);
  }
  return driver;
}

/** Whether a value designates a zone of a WebdriverIO test. */
export function isWebdriverioZone(value: unknown): value is WebdriverioZone {
  if (typeof value === "string") {
    return value !== "";
  }
  return (
    typeof value === "object" &&
    value !== null &&
    (typeof (value as WebdriverioElement).elementId === "string" || typeof (value as PromiseLike<unknown>).then === "function")
  );
}

/** The browser of WebdriverIO in the shape of a WebDriver of selenium-webdriver. */
function asSelenium(browser: WebdriverioBrowser): SeleniumDriver {
  return {
    executeScript: (script, ...args) => browser.executeScript(script, args),
    findElements: async (locator) => (await browser.findElements(locator.using, locator.value)).map(asElement),
    switchTo: () => ({
      defaultContent: () => browser.switchFrame(null),
      frame: async (tag) => browser.switchFrame(await browser.$(tag)),
    }),
    getCapabilities: async () => ({
      getBrowserName: () => browser.capabilities.browserName,
      getBrowserVersion: () => browser.capabilities.browserVersion,
    }),
    getCurrentUrl: () => browser.getUrl(),
    getTitle: () => browser.getTitle(),
    manage: () => ({ getTimeouts: () => browser.getTimeouts() }),
    sendAndGetDevToolsCommand: (command, params) => browser.sendCommandAndGetResult(command, params),
  };
}

/** A WebDriver reference as an element of the Selenium adapter: what a script gets back as its argument. */
function asElement(reference: object): SeleniumWebElement {
  const id = (reference as Record<string, string>)[ELEMENT_KEY];
  return { [ELEMENT_KEY]: id, getId: async () => id } as SeleniumWebElement;
}

/** The driver, its zones of WebdriverIO given to the Selenium adapter as its own. */
function withZones(driver: PageDriver): PageDriver {
  return new Proxy(driver, {
    get(target, property, receiver) {
      if (property === "zoneSelectorSets") {
        return async (zone: unknown, kind: "ignore" | "check", fn: Parameters<PageDriver["zoneSelectorSets"]>[2]) => {
          if (typeof zone === "string") {
            return target.zoneSelectorSets(zone, kind, fn);
          }
          const element = (await zone) as WebdriverioElement;
          return target.zoneSelectorSets(asElement({ [ELEMENT_KEY]: element.elementId }), kind, fn);
        };
      }
      const value = Reflect.get(target, property, receiver) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
