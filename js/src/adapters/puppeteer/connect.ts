import type { PuppeteerPage } from "./driver.js";

/**
 * A Chrome that a test runner launched — Cypress, TestCafe —, reached by Puppeteer (`puppeteer-core`,
 * the test's own) on the port of Chromium's protocol the runner opened: the adapters of runners take
 * the page through the Puppeteer adapter.
 */
export interface ConnectedChrome {
  pages(): Promise<(PuppeteerPage & { url(): string })[]>;
  disconnect(): Promise<void>;
}

/** The part of `puppeteer-core` the adapters use: connecting to a browser. */
interface PuppeteerCore {
  connect(options: { browserURL: string; defaultViewport: null }): Promise<ConnectedChrome>;
}

/**
 * Connects to the Chrome a test runner launched.
 *
 * @param runner the name of the runner, named by a refusal
 * @throws Error naming what to install when `puppeteer-core` is missing
 */
export async function connectChrome(host: string, port: number, runner: string): Promise<ConnectedChrome> {
  let puppeteer: PuppeteerCore;
  try {
    puppeteer = (await import("puppeteer-core" as string)).default as PuppeteerCore;
  } catch (error) {
    throw new Error(`The ${runner} adapter of Delta-QA Vision reaches Chrome by puppeteer-core: npm install --save-dev puppeteer-core`, { cause: error });
  }
  return puppeteer.connect({ browserURL: `http://${host}:${port}`, defaultViewport: null });
}
