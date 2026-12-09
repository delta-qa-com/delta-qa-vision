import type { ComparedTo } from "../core/contract.js";
import type { PageDriver } from "../core/driver.js";
import { VisionGate } from "../core/gate.js";
import { prepareChecks, type SizedChecks, type Size } from "../core/sizes.js";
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
 * How a Vision test reaches the page of an adapter: the driver, lent for one piece of work — the
 * reading of the environment, then each check. An adapter that holds a connection of its own to the
 * browser opens it for the work and lets it go after.
 *
 * @internal
 */
export type PageAccess = <T>(work: (driver: PageDriver) => Promise<T>) => Promise<T>;

/** The access to a driver the adapter holds for the whole test. @internal */
export function heldDriver(driver: PageDriver): PageAccess {
  return (work) => work(driver);
}

/**
 * Opens a Vision test on the page an adapter reaches ({@link open} for Playwright): what each adapter's
 * `open` calls, with what designates a zone in its framework. Nothing is sent: each check goes alone.
 *
 * @internal
 */
export async function openOn<Z, S extends VisionSettings>(access: PageAccess, zones: ZoneKind<Z>, settings: OnlyVisionSettings<S>): Promise<VisionTest<Z>> {
  requireSettings(settings);
  const gate = VisionGate.fromEnvironment();
  const { commit, tag, branch, baseBranch } = settings;
  const checks = await access((driver) =>
    prepareChecks(
      gate,
      driver,
      {
        ...(settings.app === undefined ? {} : { appName: settings.app }),
        testKey: settings.id,
        testName: settings.name,
        commit,
        ...(tag === null ? {} : { tag }),
        branch,
        ...(baseBranch === null ? {} : { baseBranch }),
      },
      settings.sizes,
    ),
  );
  return new VisionTest(access, zones, settings.name, commit, checks);
}

/**
 * A Vision test opened on a page: each check is sent alone as the test goes, and Delta-QA compares it in
 * the background. Nothing closes a test: the last step of the CI reads the result of its commit
 * (`npx @delta-qa/vision wait --commit <sha>`).
 */
export class VisionTest<Z = unknown> {
  readonly #access: PageAccess;
  readonly #zones: ZoneKind<Z>;
  readonly #checks: SizedChecks;
  #busy = false;

  /** @internal — a test is opened by {@link open}, or the `open` of an adapter. */
  constructor(
    access: PageAccess,
    zones: ZoneKind<Z>,
    /** The name the test is shown under. */
    readonly name: string,
    /** The commit of the checks, as given. */
    readonly commit: string,
    checks: SizedChecks,
  ) {
    this.#access = access;
    this.#zones = zones;
    this.#checks = checks;
  }

  /**
   * Sends the page as the test sees it now: at each size, the page resized then given back its
   * viewport; its resources read from the page, those Delta-QA lacks sent once for every size; then one
   * check per size, alone. The check waits for its sending only — Delta-QA compares it in the background.
   *
   * Its zones are designated at each size, in the page as it is then: the elements to ignore are left
   * out of the comparison, and with a region, only it is compared.
   *
   * @example
   * await vision.check("Cart", { ignore: [page.locator("time"), page.getByTestId("advert")] });
   * await vision.check("Basket", { region: page.locator("#basket") });
   *
   * @param name the name of the check, required: what alone pairs it with its reference; a check sent again
   *   under the same name in this test replaces the former one
   * @param settings the zones of the check — only those of {@link CheckSettings} exist
   * @returns what was sent, and what of the page could not be kept, at each size
   * @throws TypeError when the name is missing or empty, or naming an unknown or invalid setting — nothing taken
   * @throws UnsupportedDensityError when the browser of the test is not at density 1 — nothing is sent
   * @throws ZoneNotFoundError naming the zone that designates no element — nothing is sent
   * @throws ResourceUnreadableError, ResourceTooLargeError naming the resource — nothing is sent
   * @throws DeltaQaApiError when Delta-QA refuses a resource or the check
   */
  async check<S extends CheckSettings<Z>>(name: string, settings?: OnlyCheckSettings<S, Z>): Promise<VisionCheck> {
    if (typeof name !== "string" || name === "") {
      throw new TypeError("A check of the Vision API needs its name, a text that is not empty: the name alone pairs it with its reference");
    }
    if (settings !== undefined) {
      requireCheckSettings(settings, this.#zones);
    }
    if (this.#busy) {
      throw new Error("check while a check of this Vision test is still being sent: await each check");
    }
    this.#busy = true;
    try {
      const sent = await this.#access((driver) =>
        this.#checks.check(driver, name, {
          ignore: settings?.ignore ?? [],
          check: settings?.region === undefined ? [] : [settings.region],
        }),
      );
      return {
        name,
        sentResources: sent.sentResources,
        sizes: sent.checks.map(({ size, checkId, comparedTo, isNew, comparisonUrl, unreadableCanvases, unreachableResources }) => ({
          size,
          checkId,
          ...(comparedTo === undefined ? {} : { comparedTo }),
          isNew,
          comparisonUrl,
          unreadableCanvases,
          unreachableResources,
        })),
      };
    } finally {
      this.#busy = false;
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
    /** The check, as Delta-QA received it. */
    readonly checkId: string;
    /** The reference it is compared to — absent for a new check. */
    readonly comparedTo?: ComparedTo;
    /** No check of its name to compare to: a new check, never a failure — a person poses its reference in Delta-QA. */
    readonly isNew: boolean;
    /** The comparison of the check in Delta-QA, where a person judges its differences. */
    readonly comparisonUrl: string;
    /**
     * Each canvas the browser refused to read (content of another origin), not in the HTML sent, then
     * each WebGL canvas whose drawing was lost once shown (without `preserveDrawingBuffer`), sent empty.
     */
    readonly unreadableCanvases: readonly string[];
    /** Each address the page cites that no answer came for: neither sent nor cited. */
    readonly unreachableResources: readonly string[];
  }[];
}
