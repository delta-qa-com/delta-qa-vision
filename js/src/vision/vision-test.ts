import { withCleanup } from "../core/cleanup.js";
import { commitUrl } from "../core/commit.js";
import type { PageDriver } from "../core/driver.js";
import type { Result } from "../core/contract.js";
import { VisionGate } from "../core/gate.js";
import { openSizedLaunches, type SizedLaunches, type Size } from "../core/sizes.js";
import { DuplicateCheckNameError, PASSING, VisionTestFailedError } from "./errors.js";
import {
  requireCheckSettings,
  requireSettings,
  type CheckSettings,
  type ZoneKind,
  type OnlyCheckSettings,
  type OnlyVisionSettings,
  type VisionSettings,
} from "./settings.js";

/**
 * Opens a Vision test on the page an adapter drives ({@link open} for Playwright): what each adapter's
 * `open` calls, with what designates a zone in its framework.
 *
 * @internal
 */
export async function openOn<Z, S extends VisionSettings>(
  driver: PageDriver,
  zones: ZoneKind<Z>,
  settings: OnlyVisionSettings<S>,
  /** What the adapter lets go once the test is closed — its connection to the browser; nothing by default. */
  release: () => Promise<void> = async () => {},
): Promise<VisionTest<Z>> {
  requireSettings(settings);
  const gate = VisionGate.fromEnvironment();
  const { commit, tag, branch, baseBranch } = settings;
  const launches = await openSizedLaunches(
    gate,
    driver,
    {
      ...(settings.app === undefined ? {} : { appName: settings.app }),
      testKey: settings.id,
      testName: settings.name,
      commit,
      ...(tag === null ? {} : { tag }),
      ...(branch === null ? {} : { branch }),
      ...(baseBranch === null ? {} : { baseBranch }),
      saveNewTests: settings.saveNewTests ?? true,
    },
    settings.sizes,
  );
  return new VisionTest(driver, zones, settings.name, commit, launches, release);
}

/**
 * A Vision test opened on a page, until its close: its checks are sent as the test goes, compared by
 * Delta-QA after the close.
 */
export class VisionTest<Z = unknown> {
  readonly #driver: PageDriver;
  readonly #zones: ZoneKind<Z>;
  readonly #launches: SizedLaunches;
  /** What the adapter lets go once the test is closed. */
  readonly #release: () => Promise<void>;
  readonly #names = new Set<string>();
  #busy = false;
  /** The close, once called: a second call answers it again, nothing asked of Delta-QA twice. */
  #closing: Promise<VisionResults> | undefined;

  /** @internal — a test is opened by {@link open}, or the `open` of an adapter. */
  constructor(
    driver: PageDriver,
    zones: ZoneKind<Z>,
    /** The name the test is shown under. */
    readonly name: string,
    /** The commit of the launches, as given. */
    readonly commit: string,
    launches: SizedLaunches,
    release: () => Promise<void> = async () => {},
  ) {
    this.#driver = driver;
    this.#zones = zones;
    this.#launches = launches;
    this.#release = release;
  }

  /**
   * Sends the page as the test sees it now: at each size, the page resized then given back its
   * viewport; its resources read from the page, those Delta-QA lacks sent once for every size. The
   * check waits for its sending only — the comparison runs after {@link close}.
   *
   * Its zones are designated at each size, in the page as it is then: the elements to ignore are left
   * out of the comparison, and with a region, only it is compared.
   *
   * @example
   * await vision.check("Cart", { ignore: [page.locator("time"), page.getByTestId("advert")] });
   * await vision.check("Basket", { region: page.locator("#basket") });
   *
   * @param name the name of the check, unique in this test: what pairs it with its reference
   * @param settings the zones of the check — only those of {@link CheckSettings} exist
   * @returns what was sent, and what of the page could not be kept, at each size
   * @throws DuplicateCheckNameError at once, nothing taken, when the name is already taken in this test
   * @throws TypeError naming an unknown or invalid setting, nothing taken
   * @throws UnsupportedDensityError when the browser of the test is not at density 1 — nothing is sent
   * @throws ZoneNotFoundError naming the zone that designates no element — nothing is sent
   * @throws ResourceUnreadableError, ResourceTooLargeError naming the resource — nothing is sent
   * @throws DeltaQaApiError when Delta-QA refuses a resource or the check
   */
  async check<S extends CheckSettings<Z>>(name: string, settings?: OnlyCheckSettings<S, Z>): Promise<VisionCheck> {
    if (typeof name !== "string" || name === "") {
      throw new TypeError("A check of the Vision API needs its name, a text that is not empty");
    }
    if (settings !== undefined) {
      requireCheckSettings(settings, this.#zones);
    }
    this.#requireIdle("check");
    if (this.#names.has(name)) {
      throw new DuplicateCheckNameError(name);
    }
    this.#names.add(name);
    this.#busy = true;
    try {
      const sent = await this.#launches.check(this.#driver, name, {
        ignore: settings?.ignore ?? [],
        check: settings?.region === undefined ? [] : [settings.region],
      });
      return {
        name,
        sentResources: sent.sentResources,
        sizes: sent.checks.map(({ size, step, unreadableCanvases, unreachableResources }) => ({
          size,
          step,
          unreadableCanvases,
          unreachableResources,
        })),
      };
    } finally {
      this.#busy = false;
    }
  }

  /** Whether {@link close} was called: no check is sent after it. */
  get closed(): boolean {
    return this.#closing !== undefined;
  }

  /**
   * Closes every launch of the test and waits for Delta-QA to decide each result.
   *
   * Postcondition: a second call — awaited or side by side with the first — gives the same verdict,
   * the same results or the same error, without asking Delta-QA again.
   *
   * @returns the results, when each is NEW or PASSED
   * @throws VisionTestFailedError when a result is UNRESOLVED, REJECTED or FAILED — or one the SDK does
   *   not know: the Playwright test fails, the message gives the link of the commit
   * @throws LaunchResultTimeoutError when Delta-QA has not decided within the wait; DeltaQaApiError on a refusal
   */
  async close(): Promise<VisionResults> {
    if (this.#closing === undefined) {
      this.#requireIdle("close");
      this.#closing = this.#close();
    }
    return this.#closing;
  }

  async #close(): Promise<VisionResults> {
    const read = await withCleanup(() => this.#launches.close(), this.#release);
    const first = read[0];
    if (first === undefined) {
      throw new Error("A Vision test has one launch at least: none was read");
    }
    const results: VisionResults = {
      testName: this.name,
      commit: this.commit,
      commitUrl: commitUrl(first, this.commit),
      launches: read.map(({ size, result, isNew, comparisonUrl }) => ({ size, result, isNew, comparisonUrl })),
    };
    if (results.launches.some((launch) => !PASSING.includes(launch.result))) {
      throw new VisionTestFailedError(results);
    }
    return results;
  }

  #requireIdle(call: "check" | "close"): void {
    if (this.closed) {
      throw new Error(`${call} after close: this Vision test is closed — open another one`);
    }
    if (this.#busy) {
      throw new Error(`${call} while a check of this Vision test is still being sent: await each check`);
    }
  }
}

/** A check sent by {@link VisionTest.check}. */
export interface VisionCheck {
  readonly name: string;
  /** How many resources left, once for every size: none when Delta-QA held them all. */
  readonly sentResources: number;
  /** The check at each size, in the order of the sizes. */
  readonly sizes: readonly {
    readonly size: Size;
    /** The rank of the check in the launch of this size, from 1. */
    readonly step: number;
    /**
     * Each canvas the browser refused to read (content of another origin), not in the HTML sent, then
     * each WebGL canvas whose drawing was lost once shown (without `preserveDrawingBuffer`), sent empty.
     */
    readonly unreadableCanvases: readonly string[];
    /** Each address the page cites that no answer came for: neither sent nor cited. */
    readonly unreachableResources: readonly string[];
  }[];
}

/** What Delta-QA decided about a Vision test, read by {@link VisionTest.close}. */
export interface VisionResults {
  readonly testName: string;
  /** The commit of the launches. */
  readonly commit: string;
  /** The commit in Delta-QA, `<app>/ci/commit/<commit>`: the launches of the commit, to judge. */
  readonly commitUrl: string;
  /** The result of each launch, in the order of the sizes. */
  readonly launches: readonly {
    readonly size: Size;
    readonly result: Result;
    /** No reference to compare to: the result `NEW` — UNRESOLVED with it awaits a judgment. */
    readonly isNew: boolean;
    /** The comparison of the launch in Delta-QA. */
    readonly comparisonUrl: string;
  }[];
}
