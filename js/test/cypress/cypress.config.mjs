// The Cypress project of the SDK's tests: the plugin and the commands of the package as it is built
// (dist/), run by test/adapters/cypress.browser.test.ts against a local site and a local Delta-QA.
import { deltaQaVision } from "../../dist/esm/cypress-plugin.js";

export default {
  video: false,
  screenshotOnRunFailure: false,
  e2e: {
    supportFile: "support.mjs",
    specPattern: "e2e/*.cy.mjs",
    // The local site of the test, given by the environment of `cypress run`.
    baseUrl: process.env.SHOP_URL,
    setupNodeEvents: (on, config) => deltaQaVision(on, config),
  },
};
