/**
 * `@delta-qa/vision` — the Vision API: {@link open} a Vision test on the page of a Playwright test,
 * {@link VisionTest.check} each page by its name; the last step of the CI reads what Delta-QA decided
 * (`npx @delta-qa/vision wait --commit <sha>`).
 * Only the settings Delta-QA applies exist; what the SDK throws is public: a test catches it by its class.
 */
export { open } from "./vision/playwright.js";
export { VisionTest } from "./vision/vision-test.js";
export type { VisionCheck } from "./vision/vision-test.js";
export type { CheckSettings, OnlyCheckSettings } from "./vision/playwright.js";
export type { OnlyVisionSettings, VisionSettings } from "./vision/settings.js";
export type { Size } from "./core/sizes.js";
export {
  DeltaQaApiError,
  DeltaQaConfigurationError,
  DeltaQaUnreachableError,
  PageNavigatedError,
  ResourceTooLargeError,
  ResourceUnreadableError,
  UnsupportedDensityError,
  ZoneNotFoundError,
} from "./core/errors.js";
export { RESULTS } from "./core/contract.js";
export type { ComparedTo, Result } from "./core/contract.js";
