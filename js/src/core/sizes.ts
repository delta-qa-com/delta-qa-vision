import { allOrThrow } from "./all-or-throw.js";
import type { Environment, LaunchResult, OpenLaunchRequest } from "./contract.js";
import { readEnvironment } from "./environment.js";
import type { PageDriver, Size } from "./driver.js";
import type { VisionGate } from "./gate.js";
import { openLaunch, takePage, type AddedCheck, type OpenedLaunch, type ResultWait, type TakenPage } from "./launch.js";
import { sendMissingResources, type ReadResource } from "./resources.js";
import { NO_ZONES, type ZoneLocators } from "./zones.js";

/** A size of the page, in CSS points: one environment of a test — two whole numbers above 0. */
export type { Size };

/** What opens the launches of a test, but their environment: the SDK reads it in the browser. */
export type LaunchesRequest = Omit<OpenLaunchRequest, "environment">;

/** A launch of a test, and the size its pages are taken at. */
export interface SizedLaunch {
  readonly size: Size;
  readonly launch: OpenedLaunch;
}

/** A check sent to every launch of a test: the resources it sent once, and its check in each size. */
export interface SentChecks {
  /** How many resources left, once for every size: none when Delta-QA held them all. */
  readonly sentResources: number;
  /** The check of each launch, in the order of the sizes. */
  readonly checks: readonly (AddedCheck & { readonly size: Size })[];
}

/** The result of each launch of a test, in the order of the sizes. */
export type SizedResult = LaunchResult & { readonly size: Size };

/**
 * Opens the launches of one Vision test: one per size declared, each in the environment read in the
 * browser of the test ({@link readEnvironment}) at its size; without sizes, one launch at the size the
 * page has. A base branch equal to the branch is not sent, for both APIs.
 *
 * Precondition: with sizes, the page has a viewport (`viewport: null` has none to resize).
 * Postcondition: one launch per size, in their order; the page is the one the test left.
 *
 * @throws RangeError when a size is not two whole numbers above 0, is declared twice, or the list is empty
 * @throws Error when sizes are declared and the page has no viewport
 * @throws UnsupportedDensityError when the browser of the test is not at density 1 — no launch is opened
 * @throws DeltaQaApiError when Delta-QA refuses a launch
 */
export async function openSizedLaunches(
  gate: VisionGate,
  driver: PageDriver,
  request: LaunchesRequest,
  sizes?: readonly Size[],
): Promise<SizedLaunches> {
  if (sizes !== undefined) {
    requireSizes(sizes);
    await requireViewport(driver);
  }
  const read = await readEnvironment(driver);
  const environments: Environment[] =
    sizes === undefined ? [read] : sizes.map((size) => ({ ...read, width: size.width, height: size.height }));
  const { baseBranch, ...rest } = request;
  const sent: LaunchesRequest = baseBranch === undefined || baseBranch === request.branch ? rest : request;
  const launches: SizedLaunch[] = [];
  for (const environment of environments) {
    const launch = await openLaunch(gate, { ...sent, environment });
    launches.push({ size: { width: environment.width, height: environment.height }, launch });
  }
  return new SizedLaunches(gate, launches, sizes !== undefined);
}

/** The launches of one Vision test, one per size, until their close. */
export class SizedLaunches {
  readonly #gate: VisionGate;

  constructor(
    gate: VisionGate,
    readonly launches: readonly SizedLaunch[],
    /** Whether each check resizes the page to the size of each launch: sizes were declared. */
    readonly resizes: boolean,
  ) {
    this.#gate = gate;
  }

  /**
   * Sends the page to every launch: taken at each size, the page resized in the browser of the test,
   * its resize listeners run; the resources of every size declared in one request and those Delta-QA
   * lacks sent once; then one check per launch, citing its own.
   *
   * The zones are designated at each size, in the page resized: an element the layout of a size
   * moves, hides or builds anew has the selector set of that size.
   *
   * Postcondition: the page has the viewport it had before the check.
   *
   * @param name the name of the check in every launch — what pairs it with its reference
   * @param zones the zones of the check; none, the whole page is compared
   * @throws UnsupportedDensityError when the browser of the test is not at density 1 — nothing is sent
   * @throws ZoneNotFoundError naming the zone, and the size, where it designates no element — nothing is sent
   * @throws ResourceUnreadableError, ResourceTooLargeError naming the resource — nothing is sent
   * @throws DeltaQaApiError when Delta-QA refuses a resource or a check
   */
  async check(driver: PageDriver, name?: string, zones: ZoneLocators = NO_ZONES): Promise<SentChecks> {
    const taken = this.resizes
      ? await takeAtEachSize(driver, this.launches.map(({ size }) => size), zones)
      : [await takePage(driver, zones)];
    const sentResources = await sendMissingResources(this.#gate, uniqueByHash(taken.flatMap((one) => one.read.resources)));
    const checks: (AddedCheck & { size: Size })[] = [];
    for (const [rank, { size, launch }] of this.launches.entries()) {
      checks.push({ ...(await launch.addCheck(taken[rank] as TakenPage, name)), size });
    }
    return { sentResources, checks };
  }

  /**
   * Closes every launch, then waits for each result, side by side.
   *
   * @returns the terminal result of each launch, in the order of the sizes
   * @throws the error of the close or the wait that failed — an AggregateError when several did
   */
  async close(wait?: ResultWait): Promise<SizedResult[]> {
    return allOrThrow(this.launches.map(async ({ size, launch }) => ({ ...(await launch.close(wait)), size })), launchesNotClosed);
  }
}

/** The message of the AggregateError when several launches of a test fail to close. */
function launchesNotClosed(failed: number): string {
  return `${failed} launches of the test could not be closed or read`;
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
      throw new RangeError(`The size ${key} is declared twice: each size is one launch`);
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
