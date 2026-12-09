import type { SendCheckRequest, SentCheck, Zones } from "./contract.js";
import type { PageDriver } from "./driver.js";
import { requireDensity } from "./environment.js";
import { PageNavigatedError } from "./errors.js";
import type { VisionGate } from "./gate.js";
import { citedResource, readResources, type ReadResources } from "./resources.js";
import { takeSnapshot, topOf, type PageSnapshot } from "./snapshot.js";
import { designateZones, NO_ZONES, type ZoneLocators } from "./zones.js";

/** The box of a check but its name and its page: its test, its environment, its commit, its branch. */
export type CheckBox = Omit<SendCheckRequest, "name" | "url" | "title" | "html" | "engineStyles" | "resources" | "zones">;

/**
 * Sends a page already taken as a check, alone, in its box, citing its resources by their hash: Delta-QA
 * compares it in the background.
 *
 * Precondition: Delta-QA holds every resource of `taken` ({@link sendMissingResources}).
 *
 * @param name the name of the check — what alone pairs it with its reference; a text that is not empty
 * @throws TypeError when the name is not a text that is not empty — nothing is sent
 * @throws DeltaQaApiError when Delta-QA refuses the check, naming the cause and the ticket
 */
export async function sendCheck(gate: VisionGate, box: CheckBox, taken: TakenPage, name: string): Promise<PageCheck> {
  if (typeof name !== "string" || name === "") {
    throw new TypeError("A check needs its name, a text that is not empty: the name alone pairs it with its reference");
  }
  const { snapshot, read, zones } = taken;
  const sent = await gate.sendCheck({
    ...box,
    name,
    url: snapshot.url,
    title: snapshot.title,
    html: snapshot.html,
    engineStyles: snapshot.engineStyles,
    resources: read.resources.map(citedResource),
    ...(zones === undefined ? {} : { zones }),
  });
  return { ...sent, unreadableCanvases: snapshot.unreadableCanvases, unreachableResources: read.unreachable };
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
 * A page that navigates during the take — its document replaced, by a reload of its own (a service
 * worker installed) or a redirection — is taken again once its new document has loaded, once.
 *
 * @param size the size the page is taken at, named by a zone refused — absent at the page's own size
 * @throws UnsupportedDensityError naming the density of the browser, when it is not 1
 * @throws ZoneNotFoundError naming the zone that designates no element
 * @throws ResourceUnreadableError naming the resource
 * @throws PageNavigatedError when the page navigates again while its new document is taken
 */
export async function takePage(
  driver: PageDriver,
  zones: ZoneLocators = NO_ZONES,
  size?: { readonly width: number; readonly height: number },
): Promise<TakenPage> {
  try {
    return await takeOnce(driver, zones, size);
  } catch (error) {
    if (!driver.isPageChanging(error)) {
      throw error;
    }
  }
  await driver.documentLoaded(topOf(await driver.documents()));
  try {
    return await takeOnce(driver, zones, size);
  } catch (error) {
    if (driver.isPageChanging(error)) {
      throw new PageNavigatedError(await driver.url(), { cause: error });
    }
    throw error;
  }
}

async function takeOnce(
  driver: PageDriver,
  zones: ZoneLocators,
  size: { readonly width: number; readonly height: number } | undefined,
): Promise<TakenPage> {
  await requireDensity(driver);
  const designated = await designateZones(driver, zones, size);
  const snapshot = await takeSnapshot(driver);
  const read = await readResources(driver, snapshot.engineStyles);
  return designated === undefined ? { snapshot, read } : { snapshot, read, zones: designated };
}

/** A check sent: as Delta-QA received it, and what of the page could not be kept. */
export interface PageCheck extends SentCheck {
  /**
   * Each canvas the browser refused to read (content of another origin), not in the HTML sent, then each
   * WebGL canvas whose drawing was lost once shown (without `preserveDrawingBuffer`), sent empty.
   */
  readonly unreadableCanvases: readonly string[];
  /** Each address the page cites that no answer came for: neither sent nor cited, a hole in the page Delta-QA shows too. */
  readonly unreachableResources: readonly string[];
}
