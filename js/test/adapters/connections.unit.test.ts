import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WithSuppressed } from "../../src/core/cleanup.js";

/*
 * The connections the runner adapters open to the Chrome a runner launched — Cypress, TestCafe —,
 * reached by Puppeteer: here a fake Chrome, so that each path that must let a connection or a handle go
 * is provoked without a browser.
 */
const chrome = vi.hoisted(() => ({
  pages: [] as unknown[],
  disconnected: 0,
  disconnectFails: undefined as Error | undefined,
}));

vi.mock("../../src/adapters/puppeteer/connect.js", () => ({
  connectChrome: async () => ({
    pages: async () => chrome.pages,
    disconnect: async () => {
      chrome.disconnected++;
      if (chrome.disconnectFails !== undefined) {
        throw chrome.disconnectFails;
      }
    },
  }),
}));

const { connectCypress } = await import("../../src/adapters/cypress/driver.js");
const { connectTestCafe } = await import("../../src/adapters/testcafe/driver.js");

beforeEach(() => {
  chrome.pages = [];
  chrome.disconnected = 0;
  chrome.disconnectFails = undefined;
});

/** A frame of the runner page whose tag has `className`; counts the handles of its tag disposed. */
function frame(className: string, disposed: string[]) {
  return {
    url: () => "about:blank",
    parentFrame: () => null,
    evaluate: async () => ({ width: 800, height: 600 }),
    frameElement: async () => ({
      evaluate: async (fn: (tag: { classList: { contains(name: string): boolean } }) => boolean) => fn({ classList: { contains: (name) => name === className } }),
      dispose: async () => {
        disposed.push(className);
      },
      asElement: () => null,
    }),
    waitForFunction: async () => undefined,
  };
}

describe("the connection of a Cypress run", () => {
  it("disposes the handle of each frame tag it read to find the page under test", async () => {
    const disposed: string[] = [];
    const frames = [frame("spec-iframe", disposed), frame("aut-iframe", disposed)];
    chrome.pages = [{ url: () => "http://localhost:3000/__/#/specs", frames: () => frames, mainFrame: () => frames[0] }];

    const page = await connectCypress(9222);

    expect(disposed).toEqual(["spec-iframe", "aut-iframe"]);
    expect(chrome.disconnected).toBe(0);
    await page.disconnect();
  });

  it("without a page under test, disposes every handle read, lets the connection go and throws its own failure", async () => {
    const disposed: string[] = [];
    const frames = [frame("spec-iframe", disposed)];
    chrome.pages = [{ url: () => "http://localhost:3000/__/#/specs", frames: () => frames, mainFrame: () => frames[0] }];
    chrome.disconnectFails = new Error("the socket was already closed");

    const failure = await connectCypress(9222).catch((error: unknown) => error);

    expect((failure as Error).message).toMatch(/No page under test in the runner of Cypress/);
    expect((failure as WithSuppressed).suppressed).toEqual([chrome.disconnectFails]);
    expect(disposed).toEqual(["spec-iframe"]);
    expect(chrome.disconnected).toBe(1);
  });
});

describe("the connection of a TestCafe test", () => {
  const t = {
    browser: { name: "Chrome", version: "158", engine: { name: "Blink" } },
    getCurrentCDPSession: async () => ({ port: 9222, Target: { getTargetInfo: async () => ({ targetInfo: { targetId: "1", url: "https://shop.example/" } }) } }),
  };

  it("a page of the test that is not among the pages of its Chrome: the connection let go, its own failure thrown", async () => {
    chrome.disconnectFails = new Error("the socket was already closed");

    const failure = await connectTestCafe(t).catch((error: unknown) => error);

    expect((failure as Error).message).toMatch(/is not among the pages of its Chrome/);
    expect((failure as WithSuppressed).suppressed).toEqual([chrome.disconnectFails]);
    expect(chrome.disconnected).toBe(1);
  });
});
