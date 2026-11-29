import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resizeAndWait } from "../../src/adapters/frame-tree.js";
import { seleniumDriver, type SeleniumDriver } from "../../src/adapters/selenium-webdriver/driver.js";
import { RESIZE_TIMEOUT_MS } from "../../src/core/resize.js";

const SIZE = { width: 640, height: 480 };

/**
 * The window of a page, in this process: the listener the adapter adds to it is counted, and a
 * `resize` event dispatched when the test says the size applied.
 */
class FakeWindow extends EventTarget {
  listeners = 0;

  override addEventListener(...args: Parameters<EventTarget["addEventListener"]>): void {
    this.listeners++;
    super.addEventListener(...args);
  }

  override removeEventListener(...args: Parameters<EventTarget["removeEventListener"]>): void {
    this.listeners--;
    super.removeEventListener(...args);
  }
}

describe("a resize of a framework holding a tree of frames (Playwright, Puppeteer)", () => {
  let page: FakeWindow;
  let disposed: boolean;

  beforeEach(() => {
    page = new FakeWindow();
    disposed = false;
    (globalThis as { window?: unknown }).window = page;
  });

  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  /** Evaluates the page function here, in the fake window, and holds its value as a handle would. */
  const listen = async <W>(fn: () => W) => {
    const watch = fn();
    return {
      evaluate: async <R>(on: (held: W) => R | Promise<R>) => on(watch),
      dispose: async () => {
        disposed = true;
      },
    };
  };

  it("waits for the page's resize event, then takes its listener off and disposes its handle", async () => {
    await resizeAndWait({ width: 800, height: 600 }, SIZE, listen, async () => {
      page.dispatchEvent(new Event("resize"));
    });

    expect(page.listeners).toBe(0);
    expect(disposed).toBe(true);
  });

  it("a size that never applies fails within the bound, naming the size; the listener is taken off", async () => {
    const failure = await resizeAndWait({ width: 800, height: 600 }, SIZE, listen, async () => {}, 20).catch((error: unknown) => error);

    expect((failure as Error).message).toMatch(/640×480/);
    expect(page.listeners).toBe(0);
    expect(disposed).toBe(true);
  });

  it("a resize the framework refuses: its failure thrown, the listener taken off, the handle disposed", async () => {
    const refused = new Error("the framework refused the size");

    await expect(resizeAndWait({ width: 800, height: 600 }, SIZE, listen, () => Promise.reject(refused))).rejects.toBe(refused);

    expect(page.listeners).toBe(0);
    expect(disposed).toBe(true);
  });

  it(`bounds the wait at ${RESIZE_TIMEOUT_MS / 1000} s by default`, () => {
    expect(RESIZE_TIMEOUT_MS).toBe(10_000);
  });
});

describe("a resize of a WebDriver test (selenium-webdriver, WebdriverIO)", () => {
  /** A WebDriver whose page reports a size and never — or always — receives its resize event. */
  function webDriver(options: { resized: boolean; emulation?: Error }) {
    const scripts: string[] = [];
    const driver: SeleniumDriver = {
      executeScript: async (script: string) => {
        scripts.push(script);
        if (script.includes("window.innerWidth")) {
          return [800, 600];
        }
        if (script.includes("?.resized === true")) {
          return options.resized;
        }
        return undefined;
      },
      findElements: async () => [],
      switchTo: () => ({ defaultContent: async () => {}, frame: async () => {} }),
      getCapabilities: async () => ({ getBrowserName: () => "chrome", getBrowserVersion: () => "158" }),
      getCurrentUrl: async () => "https://shop.example/",
      getTitle: async () => "Shop",
      manage: () => ({ getTimeouts: async () => ({}) }),
      sendAndGetDevToolsCommand: async () => {
        if (options.emulation !== undefined) {
          throw options.emulation;
        }
        return {};
      },
    };
    const stopped = () => scripts.at(-1)?.includes("removeEventListener") === true;
    return { driver, scripts, stopped };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits for the page's resize event, then takes its listener off", async () => {
    const { driver, stopped } = webDriver({ resized: true });

    await seleniumDriver(driver).resize(SIZE);

    expect(stopped()).toBe(true);
  });

  it(`a size that never applies fails after ${RESIZE_TIMEOUT_MS / 1000} s, naming the size; the listener is taken off`, async () => {
    vi.useFakeTimers();
    const { driver, stopped } = webDriver({ resized: false });

    const failure = seleniumDriver(driver)
      .resize(SIZE)
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(RESIZE_TIMEOUT_MS + 200);

    expect(((await failure) as Error).message).toMatch(/640×480/);
    expect(stopped()).toBe(true);
  });

  it("an emulation Chromium refuses: its failure thrown, the listener taken off", async () => {
    const refused = new Error("Chromium refused the emulation");
    const { driver, stopped } = webDriver({ resized: true, emulation: refused });

    await expect(seleniumDriver(driver).resize(SIZE)).rejects.toBe(refused);

    expect(stopped()).toBe(true);
  });
});
