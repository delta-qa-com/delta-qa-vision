import { suppressing } from "./cleanup.js";

/** The most reads of resources running at once, for one document of the page. */
export const MAX_PARALLEL_READS = 8;

/**
 * `read` of each item, at most `concurrency` running at once, the values in the order of the items.
 *
 * Postcondition, on a failure: no read starts after it, and every read already running has settled
 * before the call throws — none is left using what the caller closes next.
 *
 * @throws the first failure, the failures of the reads still running then attached to it (`suppressed`)
 */
export async function mapBounded<T, R>(items: readonly T[], concurrency: number, read: (item: T) => Promise<R>): Promise<R[]> {
  const values: R[] = new Array<R>(items.length);
  const failures: unknown[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (failures.length === 0 && next < items.length) {
      const index = next++;
      try {
        values[index] = await read(items[index] as T);
      } catch (error) {
        failures.push(error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  const [first, ...after] = failures;
  if (failures.length > 0) {
    throw suppressing(first, after);
  }
  return values;
}
