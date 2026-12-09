import type { Size } from "../core/sizes.js";

/**
 * The settings of a Vision test, given to {@link open}: each one is applied by Delta-QA, and no other
 * exists — a setting it does not know does not compile.
 */
export interface VisionSettings {
  /**
   * What recognises the test, with `app`: a stable identifier, kept when the name changes.
   * A new `id` is a new test, its first checks `NEW`.
   */
  readonly id: string;
  /** The name Delta-QA shows the test under — only shown, never what recognises it. */
  readonly name: string;
  /** The application of the test: a label, with `id` what recognises it. Absent, the test has none. */
  readonly app?: string;
  /**
   * The git commit tested, its hash as the CI gives it (`process.env.GITHUB_SHA`): the same for every
   * test of the run — machines in parallel share it by giving the same text. Required, never `null`:
   * every check tests a commit; the last step of the CI waits for it (`npx @delta-qa/vision wait --commit <sha>`).
   */
  readonly commit: string;
  /**
   * The git tag of the commit, shown beside it; `null` when the commit has none — the common case.
   * Required: the SDK reads neither git nor the CI.
   */
  readonly tag: string | null;
  /**
   * The branch the checks are filed under, as the CI gives it (`process.env.GITHUB_HEAD_REF` in a pull
   * request, `process.env.GITHUB_REF_NAME` otherwise). Required, never `null`: every check is under a
   * branch — the build of a tag or of a detached commit names the branch it is built for. The SDK reads
   * neither git nor the CI.
   */
  readonly branch: string;
  /**
   * The branch whose reference is used when `branch` has none yet — the target of a pull or merge
   * request; `null` without one (a push). Equal to `branch`, it is not sent: the reference is then looked
   * for in the branch, then without a branch. Required.
   */
  readonly baseBranch: string | null;
  /**
   * The sizes the page is taken at, in CSS points: one check per size, the page resized in the
   * browser of the test at each check, its resources sent once. Absent, one check at the page's size.
   */
  readonly sizes?: readonly Size[];
}

/** The names of {@link VisionSettings}, the only ones `open` accepts. */
export const VISION_SETTINGS: readonly (keyof VisionSettings)[] = ["id", "name", "app", "commit", "tag", "branch", "baseBranch", "sizes"];

/** The settings `open` requires that may be `null` — written, never left out. */
const NULLABLE_SETTINGS = ["tag", "baseBranch"] as const;

/**
 * The settings `S` given, when each is one of {@link VisionSettings}: a setting it does not know is
 * typed `never`, so that even settings held in a variable do not compile with an unknown one.
 */
export type OnlyVisionSettings<S> = S & { readonly [K in Exclude<keyof S, keyof VisionSettings>]: never };

/**
 * Checks the settings as given at run time — by JavaScript, or past the compiler: `id`, `name`,
 * `commit` and `branch` are texts that are not empty; `tag` and `baseBranch` are given, a text that is
 * not empty or `null` — only `null`, written, says a value does not exist.
 *
 * @throws TypeError naming the unknown setting, the one left out, or the one that is not what it must be
 */
export function requireSettings(settings: VisionSettings): void {
  if (typeof settings !== "object" || settings === null) {
    throw new TypeError("open needs its settings: { id, name, … }");
  }
  for (const key of Object.keys(settings)) {
    if (!(VISION_SETTINGS as readonly string[]).includes(key)) {
      throw new TypeError(`Unknown setting of a Vision test: ${key} — the settings are ${VISION_SETTINGS.join(", ")}`);
    }
  }
  for (const key of ["id", "name"] as const) {
    if (typeof settings[key] !== "string" || settings[key] === "") {
      throw new TypeError(`The setting ${key} of a Vision test is required, a text that is not empty`);
    }
  }
  if (typeof settings.commit !== "string" || settings.commit === "") {
    throw new TypeError(
      "The setting commit of a Vision test is required, a text that is not empty — the git commit tested, " +
        `e.g. process.env.GITHUB_SHA; got ${describe(settings.commit, false)}`,
    );
  }
  if (typeof settings.branch !== "string" || settings.branch === "") {
    throw new TypeError(
      "The setting branch of a Vision test is required, a text that is not empty — the branch tested, " +
        `e.g. process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME; got ${describe(settings.branch, false)}`,
    );
  }
  for (const key of NULLABLE_SETTINGS) {
    const value: unknown = settings[key];
    if (value !== null && (typeof value !== "string" || value === "")) {
      throw new TypeError(
        `The setting ${key} of a Vision test is required, a text that is not empty or null when there is none; got ${describe(value, true)}`,
      );
    }
  }
  if (settings.app !== undefined && (typeof settings.app !== "string" || settings.app === "")) {
    throw new TypeError("The setting app of a Vision test is a text that is not empty, or left out");
  }
}

/**
 * The settings of a check, given to {@link VisionTest.check}: the zones Delta-QA applies — and no other
 * setting exists. Each element a zone designates is
 * one zone — a Playwright locator by default, what designates elements in the test framework of the
 * adapter otherwise; a zone that designates none fails the check, naming it.
 */
export interface CheckSettings<Z> {
  /**
   * The elements left out of the comparison — a date, an advert —, on both pages, whatever is checked.
   */
  readonly ignore?: readonly Z[];
  /** The only element compared, without the elements to ignore it holds. Absent, the whole page is. */
  readonly region?: Z;
}

/** What designates the zones of a check in a test framework: how to recognise one, and its name in a refusal. */
export interface ZoneKind<Z> {
  is(value: unknown): value is Z;
  /** As a refusal names it: `"a Playwright locator"`. */
  readonly named: string;
}

/** The names of {@link CheckSettings}, the only ones `check` accepts. */
export const CHECK_SETTINGS: readonly (keyof CheckSettings<unknown>)[] = ["ignore", "region"];

/** The settings `S` given to a check, when each is one of {@link CheckSettings}: an unknown one is typed `never`. */
export type OnlyCheckSettings<S, Z> = S & { readonly [K in Exclude<keyof S, keyof CheckSettings<Z>>]: never };

/**
 * Checks the settings of a check as given at run time — by JavaScript, or past the compiler.
 *
 * @throws TypeError naming the unknown setting, or the one that is not a locator, or a list of them
 */
export function requireCheckSettings<Z>(settings: CheckSettings<Z>, zones: ZoneKind<Z>): void {
  if (typeof settings !== "object" || settings === null) {
    throw new TypeError("The settings of a check are an object: { ignore?, region? }, or left out");
  }
  for (const key of Object.keys(settings)) {
    if (!(CHECK_SETTINGS as readonly string[]).includes(key)) {
      throw new TypeError(`Unknown setting of a check: ${key} — the settings are ${CHECK_SETTINGS.join(", ")}`);
    }
  }
  if (settings.ignore !== undefined && (!Array.isArray(settings.ignore) || !settings.ignore.every((zone) => zones.is(zone)))) {
    throw new TypeError(`The setting ignore of a check is a list, each ${zones.named}, or left out`);
  }
  if (settings.region !== undefined && !zones.is(settings.region)) {
    throw new TypeError(`The setting region of a check is ${zones.named}, or left out`);
  }
}

/**
 * A value refused, as a refusal names it: left out, empty, or of another type.
 *
 * @param nullable whether the setting takes `null` for a value that does not exist
 */
function describe(value: unknown, nullable: boolean): string {
  if (value === undefined) {
    return "nothing (left out, or a variable of the CI not set)";
  }
  if (value === "") {
    return nullable ? "an empty text (write null when there is none)" : "an empty text";
  }
  return value === null ? "null" : `a ${typeof value}`;
}
