/**
 * `@delta-qa/vision` — the Vision API: {@link open} a Vision test on the page of a Playwright test,
 * {@link VisionTest.check} each page by its name, {@link VisionTest.close} to read what Delta-QA decided.
 * Only the settings Delta-QA applies exist; what the SDK throws is public: a test catches it by its class.
 */
export { open } from "./vision/playwright.js";
export { VisionTest } from "./vision/vision-test.js";
export type { VisionCheck, VisionResults } from "./vision/vision-test.js";
export type { CheckSettings, OnlyCheckSettings } from "./vision/playwright.js";
export type { OnlyVisionSettings, VisionSettings } from "./vision/settings.js";
export type { Size } from "./core/sizes.js";
export { DuplicateCheckNameError, VisionTestFailedError } from "./vision/errors.js";
export {
  DeltaQaApiError,
  DeltaQaConfigurationError,
  DeltaQaUnreachableError,
  LaunchResultTimeoutError,
  LaunchResultUnreadableError,
  PageNavigatedError,
  ResourceTooLargeError,
  ResourceUnreadableError,
  UnsupportedDensityError,
  ZoneNotFoundError,
} from "./core/errors.js";
export { RESULTS } from "./core/contract.js";
export type { LaunchResult, Result } from "./core/contract.js";
