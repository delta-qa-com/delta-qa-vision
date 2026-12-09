import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CypressPluginEvents } from "../../src/cypress-plugin.js";

/*
 * The plugin of Cypress keeps one connection to the browser of the run: here a fake connection and a
 * fake Vision test, so that each path that must let the connection go is provoked without a browser.
 */
const run = vi.hoisted(() => ({
  connections: 0,
  disconnected: 0,
  openFails: undefined as Error | undefined,
}));

vi.mock("../../src/adapters/cypress/driver.js", () => ({
  requireCypressBrowser: () => undefined,
  connectCypress: async () => {
    run.connections++;
    return {
      driver: {},
      refresh: async () => undefined,
      disconnect: async () => {
        run.disconnected++;
      },
    };
  },
}));

vi.mock("../../src/vision/vision-test.js", () => ({
  heldDriver: (driver: unknown) => (work: (held: unknown) => Promise<unknown>) => work(driver),
  openOn: async () => {
    if (run.openFails !== undefined) {
      throw run.openFails;
    }
    return { check: async () => ({}) };
  },
}));

const { deltaQaVision } = await import("../../src/cypress-plugin.js");

/** The events the plugin registered, as Cypress holds them. */
function registered() {
  const listeners: Record<string, (...args: never[]) => unknown> = {};
  let tasks: Record<string, (argument: never) => unknown> = {};
  const on = ((event: string, listener: never) => {
    if (event === "task") {
      tasks = listener;
    } else {
      listeners[event] = listener;
    }
  }) as CypressPluginEvents;
  deltaQaVision(on, {});
  const launch = (port: number) =>
    (listeners["before:browser:launch"] as (browser: unknown, options: { args: string[] }) => Promise<unknown>)({}, { args: [`--remote-debugging-port=${port}`] });
  const open = () =>
    (tasks["deltaqa:open"] as (argument: unknown) => Promise<string>)({ browser: { name: "chrome", family: "chromium", version: "158" }, settings: {} });
  const afterSpec = () => (listeners["after:spec"] as () => Promise<void>)();
  return { launch, open, afterSpec };
}

beforeEach(() => {
  run.connections = 0;
  run.disconnected = 0;
  run.openFails = undefined;
});

describe("the connection of the Cypress plugin to the browser", () => {
  it("is kept from one Vision test to the next, and let go at the end of the spec", async () => {
    const plugin = registered();
    await plugin.launch(9222);

    await plugin.open();
    await plugin.open();
    expect(run.connections).toBe(1);
    expect(run.disconnected).toBe(0);

    await plugin.afterSpec();
    expect(run.disconnected).toBe(1);
  });

  it("is let go when Cypress launches its browser again: the browser it reached is gone", async () => {
    const plugin = registered();
    await plugin.launch(9222);
    await plugin.open();

    await plugin.launch(9333);

    expect(run.disconnected).toBe(1);
    await plugin.open();
    expect(run.connections).toBe(2);
  });

  it("is let go when the open that made it fails, the open's failure thrown", async () => {
    const plugin = registered();
    await plugin.launch(9222);
    run.openFails = new Error("The page has no viewport to resize");

    await expect(plugin.open()).rejects.toBe(run.openFails);

    expect(run.connections).toBe(1);
    expect(run.disconnected).toBe(1);
  });

  it("is kept when an open fails while another Vision test uses it", async () => {
    const plugin = registered();
    await plugin.launch(9222);
    await plugin.open();
    run.openFails = new Error("The page has no viewport to resize");

    await expect(plugin.open()).rejects.toBe(run.openFails);

    expect(run.disconnected).toBe(0);
  });
});
