import { sendCheck, takePage, type CheckBox, type PageCheck, type TakenPage } from "./check.js";
import type { Environment } from "./contract.js";
import { readEnvironment } from "./environment.js";
import type { PageDriver, Size } from "./driver.js";
import type { VisionGate } from "./gate.js";
import { sendMissingResources, type ReadResource } from "./resources.js";
import { NO_ZONES, type ZoneLocators } from "./zones.js";

/** A size of the page, in CSS points: one environment of a test — two whole numbers above 0. */
export type { Size };

/** The box of the checks of a test, but their environment: the SDK reads it in the browser. */
export type ChecksBox = Omit<CheckBox, "environment">;

/** A check sent at every size of a test: the resources it sent once, and its check at each size. */
export interface SentChecks {
  /** How many resources left, once for every size: none when Delta-QA held them all. */
  readonly sentResources: number;
  /** The check at each size, in the order of the sizes. */
  readonly checks: readonly (PageCheck & { readonly size: Size })[];
}

/**
 * Prepares the checks of one Vision test: one environment per size declared, each read in the browser
 * of the test ({@link readEnvironment}) at its size; without sizes, one at the size the page has. A base
 * branch equal to the branch is not sent, for both APIs. Nothing is sent to Delta-QA: each check goes
 * alone ({@link SizedChecks.check}).
 *
 * Precondition: with sizes, the page has a viewport (`viewport: null` has none to resize).
 *
 * @throws RangeError when a size is not two whole numbers above 0, is declared twice, or the list is empty
 * @throws Error when sizes are declared and the page has no viewport
 * @throws UnsupportedDensityError when the browser of the test is not at density 1
 */
export async function prepareChecks(gate: VisionGate, driver: PageDriver, box: ChecksBox, sizes?: readonly Size[]): Promise<SizedChecks> {
  if (sizes !== undefined) {
    requireSizes(sizes);
    await requireViewport(driver);
  }
  const read = await readEnvironment(driver);
  const environments: Environment[] =
    sizes === undefined ? [read] : sizes.map((size) => ({ ...read, width: size.width, height: size.height }));
  const { baseBranch, ...rest } = box;
  const sent: ChecksBox = baseBranch === undefined || baseBranch === box.branch ? rest : box;
  return new SizedChecks(gate, sent, environments, sizes !== undefined);
}

/** The checks of one Vision test: its box, and one environment per size. */
export class SizedChecks {
  readonly #gate: VisionGate;
  readonly #box: ChecksBox;

  constructor(
    gate: VisionGate,
    box: ChecksBox,
    /** The environment of each size, in the order of the sizes. */
    readonly environments: readonly Environment[],
    /** Whether each check resizes the page to each size: sizes were declared. */
    readonly resizes: boolean,
  ) {
    this.#gate = gate;
    this.#box = box;
  }

  /**
   * Sends the page at every size: taken at each size, the page resized in the browser of the test, its
   * resize listeners run; the resources of every size declared in one request and those Delta-QA lacks
   * sent once; then one check per size, alone, citing its own.
   *
   * The zones are designated at each size, in the page resized: an element the layout of a size
   * moves, hides or builds anew has the selector set of that size.
   *
   * Postcondition: the page has the viewport it had before the check.
   *
   * @param name the name of the check at every size — what alone pairs it with its reference
   * @param zones the zones of the check; none, the whole page is compared
   * @throws TypeError when the name is not a text that is not empty — nothing is taken
   * @throws UnsupportedDensityError when the browser of the test is not at density 1 — nothing is sent
   * @throws ZoneNotFoundError naming the zone, and the size, where it designates no element — nothing is sent
   * @throws ResourceUnreadableError, ResourceTooLargeError naming the resource — nothing is sent
   * @throws DeltaQaApiError when Delta-QA refuses a resource or a check
   */
  async check(driver: PageDriver, name: string, zones: ZoneLocators = NO_ZONES): Promise<SentChecks> {
    if (typeof name !== "string" || name === "") {
      throw new TypeError("A check needs its name, a text that is not empty: the name alone pairs it with its reference");
    }
    const sizes = this.environments.map(({ width, height }) => ({ width, height }));
    const taken = this.resizes ? await takeAtEachSize(driver, sizes, zones) : [await takePage(driver, zones)];
    const sentResources = await sendMissingResources(this.#gate, uniqueByHash(taken.flatMap((one) => one.read.resources)));
    const checks: (PageCheck & { size: Size })[] = [];
    for (const [rank, environment] of this.environments.entries()) {
      const size = { width: environment.width, height: environment.height };
      checks.push({ ...(await sendCheck(this.#gate, { ...this.#box, environment }, taken[rank] as TakenPage, name)), size });
    }
    return { sentResources, checks };
  }
}

/** Takes the page and designates its zones at each size, in order, then gives it back its viewport. */
async function takeAtEachSize(driver: PageDriver, sizes: readonly Size[], zones: ZoneLocators): Promise<TakenPage[]> {
  const before = await requireViewport(driver);
  const taken: TakenPage[] = [];
  let failure: unknown;
  try {
    for (const size of sizes) {
      await driver.resize(size);
      taken.push(await takePage(driver, zones, size));
    }
  } catch (error) {
    failure = error;
  }
  try {
    await driver.resize(before);
  } catch (error) {
    throw failure === undefined ? error : new AggregateError([failure, error], "The check failed, then the page could not get its viewport back");
  }
  if (failure !== undefined) {
    throw failure;
  }
  return taken;
}

/** Each resource once, by its hash: the sizes of a page cite the same ones mostly. */
function uniqueByHash(resources: readonly ReadResource[]): ReadResource[] {
  return [...new Map(resources.map((resource) => [resource.sha256, resource])).values()];
}

function requireSizes(sizes: readonly Size[]): void {
  if (sizes.length === 0) {
    throw new RangeError("sizes is empty: declare at least one size, or leave sizes out to take the page at its own size");
  }
  const seen = new Set<string>();
  for (const size of sizes) {
    if (!Number.isInteger(size.width) || !Number.isInteger(size.height) || size.width <= 0 || size.height <= 0) {
      throw new RangeError(`A size is two whole numbers of CSS points above 0, got ${JSON.stringify(size)}`);
    }
    const key = `${size.width}x${size.height}`;
    if (seen.has(key)) {
      throw new RangeError(`The size ${key} is declared twice: each size is one check`);
    }
    seen.add(key);
  }
}

async function requireViewport(driver: PageDriver): Promise<Size> {
  const viewport = await driver.viewport();
  if (viewport === null) {
    throw new Error(
      "The page has no viewport to resize (its context was made with viewport: null): give the context a viewport, or declare no sizes",
    );
  }
  return viewport;
}
