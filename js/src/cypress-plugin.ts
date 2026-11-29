/**
 * `@delta-qa/vision/cypress/plugin` — the Node side of the Vision API in Cypress: called from
 * `setupNodeEvents`, it keeps the port of Chromium's protocol Cypress opens for its browser, and answers
 * the commands of `@delta-qa/vision/cypress` (`cy.visionOpen`, `cy.visionCheck`, `cy.visionClose`) by
 * the core — the same files sent for the same page as every adapter.
 *
 * @example
 * // cypress.config.js
 * import { deltaQaVision } from "@delta-qa/vision/cypress/plugin";
 * export default defineConfig({ e2e: { setupNodeEvents: (on, config) => deltaQaVision(on, config) } });
 */
import { connectCypress, requireCypressBrowser, type CypressBrowser, type CypressPage } from "./adapters/cypress/driver.js";
import { afterFailure } from "./core/cleanup.js";
import type { OnlyVisionSettings, VisionSettings, ZoneKind } from "./vision/settings.js";
import { openOn, type VisionCheck, type VisionResults, type VisionTest } from "./vision/vision-test.js";

/** What Cypress gives `setupNodeEvents` to register on: the events the plugin listens to. */
export interface CypressPluginEvents {
  (event: "before:browser:launch", listener: (browser: unknown, options: { args: string[] }) => unknown): void;
  (event: "after:spec", listener: () => unknown): void;
  (event: "task", tasks: Record<string, (argument: never) => unknown>): void;
}

/** The zones of a Cypress test: CSS selectors of the page under test. */
const CYPRESS_ZONES: ZoneKind<string> = { is: (value: unknown): value is string => typeof value === "string" && value !== "", named: "a CSS selector" };

/** The settings of a check of a Cypress test: its zones are CSS selectors. */
export interface CypressCheckSettings {
  readonly ignore?: readonly string[];
  readonly region?: string;
}

/**
 * Registers the Vision API of Delta-QA in a Cypress run.
 *
 * The connection to the browser is kept from one Vision test to the next, and let go — with the
 * Vision tests left open — at the end of each spec, when Cypress launches a browser again (the one
 * reached is gone), and when the open that made it fails.
 *
 * @returns the configuration, unchanged
 */
export function deltaQaVision<C>(on: CypressPluginEvents, config: C): C {
  let port: number | undefined;
  let page: CypressPage | undefined;
  let next = 0;
  const opened = new Map<string, VisionTest<string>>();
  /** Lets the connection go, and the Vision tests opened through it. */
  const letGo = async (): Promise<void> => {
    opened.clear();
    const connected = page;
    page = undefined;
    await connected?.disconnect();
  };
  on("before:browser:launch", async (_browser, options) => {
    await letGo();
    const given = options.args.find((arg) => arg.startsWith("--remote-debugging-port="));
    port = given === undefined ? undefined : Number(given.slice("--remote-debugging-port=".length));
    return options;
  });
  on("after:spec", letGo);
  const testOf = (id: string): VisionTest<string> => {
    const test = opened.get(id);
    if (test === undefined) {
      throw new Error(`No Vision test ${id} is open: cy.visionOpen comes first`);
    }
    return test;
  };
  on("task", {
    "deltaqa:open": async ({ browser, settings }: { browser: CypressBrowser; settings: VisionSettings }): Promise<string> => {
      requireCypressBrowser(browser);
      if (port === undefined) {
        throw new Error("Cypress opened no port of Chromium's protocol for its browser: register deltaQaVision in setupNodeEvents");
      }
      const made = page === undefined;
      page ??= await connectCypress(port);
      let test: VisionTest<string>;
      try {
        test = await openOn(page.driver, CYPRESS_ZONES, settings as OnlyVisionSettings<VisionSettings>);
      } catch (error) {
        // A connection this open made, which no Vision test uses: let go at once.
        throw made && opened.size === 0 ? await afterFailure(error, letGo) : error;
      }
      const id = `vision-${++next}`;
      opened.set(id, test);
      return id;
    },
    "deltaqa:check": async ({ id, name, settings }: { id: string; name: string; settings?: CypressCheckSettings }): Promise<VisionCheck> => {
      await page?.refresh();
      return testOf(id).check(name, settings);
    },
    "deltaqa:close": async ({ id }: { id: string }): Promise<VisionResults | null> => {
      const test = opened.get(id);
      if (test === undefined) {
        return null;
      }
      try {
        return await test.close();
      } finally {
        opened.delete(id);
      }
    },
  });
  return config;
}
