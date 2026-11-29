import { afterFailure } from "../../core/cleanup.js";
import type { PageDriver } from "../../core/driver.js";
import { UnsupportedBrowserError } from "../../core/errors.js";
import { connectChrome, type ConnectedChrome } from "../puppeteer/connect.js";
import { puppeteerDriver } from "../puppeteer/driver.js";

/*
 * TestCafe runs a test in Node and drives Chrome by Chromium's protocol (its default "native automation"): it gives the test its session (`t.getCurrentCDPSession()`), a client of
 * chrome-remote-interface on the page, which names the port it reached. The adapter reaches the same
 * Chrome on that port by Puppeteer (`puppeteer-core`, the test's own) and takes the page of the test.
 */

/** The client of Chromium's protocol TestCafe gives a test: where it reached Chrome, and its target. */
export interface TestCafeCdpClient {
  readonly host?: string;
  readonly port?: number;
  readonly Target: { getTargetInfo(): Promise<{ targetInfo: { targetId: string; url: string } }> };
}

/** The controller of a TestCafe test (`t`): its browser, and its session of Chromium's protocol. */
export interface TestCafeController {
  readonly browser: { readonly name: string; readonly version: string; readonly engine?: { readonly name: string } };
  getCurrentCDPSession(): Promise<TestCafeCdpClient | undefined | null>;
}

/** The page of a TestCafe test as the core takes it, until {@link disconnect}. */
export interface TestCafePage {
  readonly driver: PageDriver;
  disconnect(): Promise<void>;
}

/**
 * Takes the page of a TestCafe test.
 *
 * @throws UnsupportedBrowserError when the browser of the test is not Chrome, Chromium or Edge
 * @throws Error naming the setting to give when TestCafe gives no session of Chromium's protocol
 */
export async function connectTestCafe(t: TestCafeController): Promise<TestCafePage> {
  if (t.browser.engine?.name !== "Blink") {
    throw new UnsupportedBrowserError(`${t.browser.name} ${t.browser.version}`);
  }
  const cdp = await t.getCurrentCDPSession();
  if (cdp === undefined || cdp === null || cdp.port === undefined) {
    throw new Error("TestCafe gives this test no session of Chromium's protocol: run it in native automation (the default), not with --disable-native-automation");
  }
  const { targetInfo } = await cdp.Target.getTargetInfo();
  const browser: ConnectedChrome = await connectChrome(cdp.host ?? "127.0.0.1", cdp.port, "TestCafe");
  try {
    const page = (await browser.pages()).find((candidate) => candidate.url() === targetInfo.url);
    if (page === undefined) {
      throw new Error(`The page of the TestCafe test (${targetInfo.url}) is not among the pages of its Chrome`);
    }
    return { driver: puppeteerDriver(page, { framework: "TestCafe" }), disconnect: () => browser.disconnect() };
  } catch (error) {
    throw await afterFailure(error, () => browser.disconnect());
  }
}
