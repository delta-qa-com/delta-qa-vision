import { setTimeout as sleep } from "node:timers/promises";
import type { Check, ComparedTo, Launch, LaunchResult, OpenLaunchRequest, Zones } from "./contract.js";
import type { PageDriver } from "./driver.js";
import { requireDensity } from "./environment.js";
import { DeltaQaApiError, LaunchResultTimeoutError } from "./errors.js";
import type { VisionGate } from "./gate.js";
import { citedResource, readResources, sendMissingResources, type ReadResources } from "./resources.js";
import { takeSnapshot, type PageSnapshot } from "./snapshot.js";
import { designateZones, NO_ZONES, type ZoneLocators } from "./zones.js";

/** The wait for the result of a closed launch: bounded, read again at an interval. */
export interface ResultWait {
  /** The longest wait, in ms, readings included; above 0. */
  readonly timeoutMs: number;
  /** The pause between two readings, in ms. */
  readonly pollIntervalMs: number;
}

/** 15 minutes, a reading every 2 seconds. */
export const DEFAULT_RESULT_WAIT: ResultWait = { timeoutMs: 15 * 60 * 1000, pollIntervalMs: 2000 };

/**
 * Opens a launch: one Vision test in one environment.
 *
 * @throws DeltaQaApiError when Delta-QA refuses it, naming the cause and the ticket
 */
export async function openLaunch(gate: VisionGate, request: OpenLaunchRequest): Promise<OpenedLaunch> {
  return new OpenedLaunch(gate, await gate.openLaunch(request));
}

/** A launch opened on Delta-QA, until its close. */
export class OpenedLaunch {
  readonly launchId: string;
  readonly isNew: boolean;
  /** The reference it is compared to — absent for a launch whose result is `NEW`. */
  readonly comparedTo?: ComparedTo;
  readonly #gate: VisionGate;

  constructor(gate: VisionGate, launch: Launch) {
    this.#gate = gate;
    this.launchId = launch.launchId;
    this.isNew = launch.isNew;
    if (launch.comparedTo !== undefined) {
      this.comparedTo = launch.comparedTo;
    }
  }

  /**
   * Sends the page as the test sees it
   * ({@link takePage}): a check of the launch, compared at the close. The resources it cites are
   * read from the page ({@link readResources}), those Delta-QA lacks sent first
   * ({@link sendMissingResources}); the check cites them by their hash, never their bytes.
   *
   * @param name the name of the check — what pairs it with its reference; absent, its rank does
   * @param zones the zones of the check ({@link designateZones}); none, the whole page is compared
   * @returns the rank of the check, how many resources were sent, each canvas the browser refused to
   * read (not in the HTML) or whose WebGL drawing was lost (sent empty), and each resource no answer
   * came for (not cited)
   * @throws DeltaQaApiError when Delta-QA refuses the check or a resource, naming the cause and the ticket
   * @throws ResourceUnreadableError, ResourceTooLargeError naming the resource — nothing is sent
   * @throws ZoneNotFoundError naming the zone that designates no element — nothing is sent
   */
  async check(driver: PageDriver, name?: string, zones: ZoneLocators = NO_ZONES): Promise<SentCheck> {
    const taken = await takePage(driver, zones);
    const sentResources = await sendMissingResources(this.#gate, taken.read.resources);
    return { ...(await this.addCheck(taken, name)), sentResources };
  }

  /**
   * Sends a page already taken as a check of the launch, citing its resources by their hash.
   *
   * Precondition: Delta-QA holds every resource of `taken` ({@link sendMissingResources}).
   *
   * @param name the name of the check — what pairs it with its reference; absent, its rank does
   * @throws DeltaQaApiError when Delta-QA refuses the check, naming the cause and the ticket
   */
  async addCheck(taken: TakenPage, name?: string): Promise<AddedCheck> {
    const { snapshot, read, zones } = taken;
    const check = await this.#gate.addCheck(this.launchId, {
      ...(name === undefined ? {} : { name }),
      url: snapshot.url,
      title: snapshot.title,
      html: snapshot.html,
      engineStyles: snapshot.engineStyles,
      resources: read.resources.map(citedResource),
      ...(zones === undefined ? {} : { zones }),
    });
    return { step: check.step, unreadableCanvases: snapshot.unreadableCanvases, unreachableResources: read.unreachable };
  }

  /**
   * Closes the launch, then reads its result until Delta-QA has decided it.
   *
   * A launch the server already closed — left without a check for its delay (30 minutes by default) —
   * has its close refused (`LAUNCH_CLOSED`): its result is read the same way, as `openapi/v1.yaml` says.
   * The SDK closes a launch once (its tests memoise their close), so this refusal is the server's close.
   *
   * @returns the terminal result — any result but RUNNING; what fails the test is the caller's to say
   * @throws LaunchResultTimeoutError when the wait runs out; the launch keeps running on Delta-QA
   * @throws DeltaQaApiError when Delta-QA refuses the close for another cause, or a reading
   */
  async close(wait: ResultWait = DEFAULT_RESULT_WAIT): Promise<LaunchResult> {
    requireWait(wait);
    await this.#closeOnce();
    return waitForResult(this.#gate, this.launchId, wait);
  }

  /** Closes the launch; one the server already closed (`LAUNCH_CLOSED`) is closed: nothing more to do. */
  async #closeOnce(): Promise<void> {
    try {
      await this.#gate.closeLaunch(this.launchId);
    } catch (error) {
      if (!(error instanceof DeltaQaApiError) || error.code !== "LAUNCH_CLOSED") {
        throw error;
      }
      // Closed by the server, left without a check for its delay, and compared the same way.
    }
  }
}

/** A page taken from the test's browser: its snapshot, the resources it cites, read, and its zones. */
export interface TakenPage {
  readonly snapshot: PageSnapshot;
  readonly read: ReadResources;
  /** The zones of the check, designated in this page; absent without any. */
  readonly zones?: Zones;
}

/**
 * Refuses a page at another density than 1 ({@link requireDensity}), designates the zones of the
 * check in the page as the test left it ({@link designateZones}), then takes the page as the test
 * sees it ({@link takeSnapshot}) and reads the resources it cites
 * ({@link readResources}); nothing is sent.
 *
 * @param size the size the page is taken at, named by a zone refused — absent at the page's own size
 * @throws UnsupportedDensityError naming the density of the browser, when it is not 1
 * @throws ZoneNotFoundError naming the zone that designates no element
 * @throws ResourceUnreadableError naming the resource
 */
export async function takePage(
  driver: PageDriver,
  zones: ZoneLocators = NO_ZONES,
  size?: { readonly width: number; readonly height: number },
): Promise<TakenPage> {
  await requireDensity(driver);
  const designated = await designateZones(driver, zones, size);
  const snapshot = await takeSnapshot(driver);
  const read = await readResources(driver, snapshot.engineStyles);
  return designated === undefined ? { snapshot, read } : { snapshot, read, zones: designated };
}

/** A check added to a launch: its rank, and what of the page could not be kept. */
export interface AddedCheck extends Check {
  /**
   * Each canvas the browser refused to read (content of another origin), not in the HTML sent, then each
   * WebGL canvas whose drawing was lost once shown (without `preserveDrawingBuffer`), sent empty.
   */
  readonly unreadableCanvases: readonly string[];
  /** Each address the page cites that no answer came for: neither sent nor cited, a hole in the page Delta-QA shows too. */
  readonly unreachableResources: readonly string[];
}

/** A check sent: its rank in the launch, what of the page could not be kept, and how many resources left with it. */
export interface SentCheck extends AddedCheck {
  /** How many resources left with the check: none when Delta-QA held them all. */
  readonly sentResources: number;
}

/**
 * Reads the result of a closed launch until it is no longer RUNNING, within `wait.timeoutMs` — a reading
 * that does not answer is cut at the bound too.
 */
async function waitForResult(gate: VisionGate, launchId: string, wait: ResultWait): Promise<LaunchResult> {
  const deadline = Date.now() + wait.timeoutMs;
  let last: LaunchResult | undefined;
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new LaunchResultTimeoutError(launchId, wait.timeoutMs, last);
    }
    const signal = AbortSignal.timeout(remaining);
    try {
      last = await gate.readLaunch(launchId, signal);
    } catch (error) {
      if (signal.aborted) {
        throw new LaunchResultTimeoutError(launchId, wait.timeoutMs, last, { cause: error });
      }
      throw error;
    }
    if (last.result !== "RUNNING") {
      return last;
    }
    await sleep(Math.min(wait.pollIntervalMs, Math.max(deadline - Date.now(), 0)));
  }
}

function requireWait(wait: ResultWait): void {
  if (!(wait.timeoutMs > 0) || !(wait.pollIntervalMs >= 0) || !Number.isFinite(wait.timeoutMs)) {
    throw new RangeError(
      "The wait for the result of a launch needs a timeoutMs above 0 and a pollIntervalMs of 0 or more, " +
        `got ${wait.timeoutMs} and ${wait.pollIntervalMs}`,
    );
  }
}
