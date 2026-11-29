import { MAX_ZONES, type SelectorSet, type Zone, type Zones } from "./contract.js";
import type { PageDriver } from "./driver.js";
import { ZoneNotFoundError } from "./errors.js";
import { capture } from "./page-script.js";

/**
 * The zones of a check, as the test designates them, in the words of its framework — a locator, a
 * selector, the handle of an element: each element designated is one zone.
 */
export interface ZoneLocators {
  /** The elements left out of the comparison, whatever is checked. */
  readonly ignore: readonly unknown[];
  /** The only elements compared; empty, the whole page is. */
  readonly check: readonly unknown[];
}

/** No zone: the whole page is compared. */
export const NO_ZONES: ZoneLocators = { ignore: [], check: [] };

/**
 * Designates each zone by the selector set of its elements, built in the page as the check takes it
 * (`selectorSets` of the capture script): every element a zone
 * designates is one zone. Delta-QA finds
 * each again, on both pages it compares, by its set.
 *
 * Precondition: the page is the one each zone was made on.
 * Postcondition: the zones, `undefined` without any; the page is unchanged.
 *
 * @param size the size the page is taken at, named by a refusal — absent at the page's own size
 * @throws ZoneNotFoundError naming the zone that designates no element, or the handle of an element no
 *   longer in the page
 * @throws TypeError when a zone is of another page, or designates an element of a frame
 * @throws RangeError when a list holds more elements than Delta-QA admits
 */
export async function designateZones(
  driver: PageDriver,
  zones: ZoneLocators,
  size?: { readonly width: number; readonly height: number },
): Promise<Zones | undefined> {
  const ignore = await designate(driver, "ignore", zones.ignore, size);
  const check = await designate(driver, "check", zones.check, size);
  if (ignore.length === 0 && check.length === 0) {
    return undefined;
  }
  return { ...(ignore.length === 0 ? {} : { ignore }), ...(check.length === 0 ? {} : { check }) };
}

async function designate(
  driver: PageDriver,
  kind: "ignore" | "check",
  designated: readonly unknown[],
  size: { readonly width: number; readonly height: number } | undefined,
): Promise<Zone[]> {
  const zones: Zone[] = [];
  for (const zone of designated) {
    const { described, sets } = await driver.zoneSelectorSets(zone, kind, capture("selectorSets"));
    if (sets.length === 0) {
      throw new ZoneNotFoundError(kind, described, size);
    }
    for (const selectorSet of sets) {
      if (selectorSet === null) {
        throw new TypeError(`The zone to ${kind} ${described} designates an element of a frame: a zone is an element of the page itself`);
      }
      zones.push({ selectorSet: selectorSet as SelectorSet });
    }
  }
  if (zones.length > MAX_ZONES) {
    throw new RangeError(`The zones to ${kind} designate ${zones.length} elements, more than the ${MAX_ZONES} Delta-QA admits in a check`);
  }
  return zones;
}
