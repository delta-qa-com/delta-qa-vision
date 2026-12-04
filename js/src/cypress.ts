/// <reference types="cypress" />
/**
 * `@delta-qa/vision/cypress` — the Vision API in a Cypress test, imported by its support file: the
 * commands `cy.visionOpen`, `cy.visionCheck` and `cy.visionClose`, which the plugin
 * (`@delta-qa/vision/cypress/plugin`, in `setupNodeEvents`) answers by the core. A Vision test left
 * open is closed after its Cypress test, which fails when a difference awaits a judgment. Chrome,
 * Chromium or Edge (`cypress run --browser chrome`).
 *
 * @example
 * cy.visit("/cart");
 * // the commit and the branch of the CI, exposed by the configuration: expose: { commit: process.env.GITHUB_SHA, branch: process.env.GITHUB_REF_NAME }
 * cy.visionOpen({ id: "cart", name: "Cart", commit: Cypress.expose("commit"), tag: null, branch: Cypress.expose("branch"), baseBranch: null });
 * cy.visionCheck("Cart", { ignore: ["time", "#advert"] });
 * cy.visionClose();
 */
import type { CypressCheckSettings } from "./cypress-plugin.js";
import type { VisionSettings } from "./vision/settings.js";
import type { VisionCheck, VisionResults } from "./vision/vision-test.js";

/** The longest wait of a command for the plugin: a check sends the page, a close waits for the verdict. */
const PLUGIN_TIMEOUT_MS = 20 * 60 * 1000;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Cypress {
    interface Chainable {
      /** Opens a Vision test on the page under test — only the settings of the Vision API exist. */
      visionOpen(settings: VisionSettings): Chainable<string>;
      /** Sends the page under test as a check of the Vision test last opened, its zones CSS selectors. */
      visionCheck(name: string, settings?: CypressCheckSettings): Chainable<VisionCheck>;
      /** Closes the Vision test last opened and waits for Delta-QA's verdict; fails when a difference awaits a judgment. */
      visionClose(): Chainable<VisionResults | null>;
    }
  }
}

/** The Vision tests opened in the current Cypress test, the last one last. */
const opened: string[] = [];

const task = <T>(name: string, argument: object) => cy.task<T>(name, argument, { timeout: PLUGIN_TIMEOUT_MS, log: false });

Cypress.Commands.add("visionOpen", (settings: VisionSettings) =>
  task<string>("deltaqa:open", { browser: { name: Cypress.browser.name, family: Cypress.browser.family, version: Cypress.browser.version }, settings }).then(
    (id) => {
      opened.push(id);
      return id;
    },
  ),
);

Cypress.Commands.add("visionCheck", (name: string, settings?: CypressCheckSettings) => {
  const id = opened.at(-1);
  if (id === undefined) {
    throw new Error("cy.visionCheck before cy.visionOpen: open a Vision test first");
  }
  return task<VisionCheck>("deltaqa:check", { id, name, ...(settings === undefined ? {} : { settings }) });
});

Cypress.Commands.add("visionClose", () => {
  const id = opened.pop();
  return id === undefined ? cy.wrap<VisionResults | null>(null) : task<VisionResults | null>("deltaqa:close", { id });
});

afterEach(() => {
  // A Vision test left open is closed with its Cypress test: its verdict fails it.
  while (opened.length > 0) {
    task("deltaqa:close", { id: opened.pop() as string });
  }
});

export {};
