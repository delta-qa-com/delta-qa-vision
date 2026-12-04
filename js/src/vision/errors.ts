import type { VisionResults } from "./vision-test.js";

/**
 * A check is named as one already taken in this test: the Vision API pairs each check with its
 * reference by its name, so a name is used once per test. Nothing is taken nor sent.
 */
export class DuplicateCheckNameError extends Error {
  override readonly name = "DuplicateCheckNameError";

  /** @param checkName the name already taken */
  constructor(readonly checkName: string) {
    super(`The check "${checkName}" is already taken in this Vision test: give each check of a test its own name`);
  }
}

/**
 * Delta-QA decided a launch of the test UNRESOLVED (a difference to judge), REJECTED (a difference judged
 * a bug) or FAILED: the test fails — a new test (NEW) never does, a person poses its reference in Delta-QA. The message gives
 * the link of the commit, where a person judges the differences, never the API key.
 */
export class VisionTestFailedError extends Error {
  override readonly name = "VisionTestFailedError";

  /** @param results the result of every launch of the test, and the link of its commit */
  constructor(readonly results: VisionResults) {
    const failed = results.launches.filter((launch) => !PASSING.includes(launch.result));
    super(
      `Delta-QA: the Vision test "${results.testName}" did not pass — ` +
        failed.map((launch) => `${launch.size.width}×${launch.size.height}: ${launch.result}${launch.isNew ? " (new test)" : ""}`).join(", ") +
        `. Judge it in Delta-QA: ${results.commitUrl}`,
    );
  }
}

/** The results that let the test pass: NEW and PASSED. Any other fails it, one the SDK does not know included. */
export const PASSING: readonly string[] = ["NEW", "PASSED"];
