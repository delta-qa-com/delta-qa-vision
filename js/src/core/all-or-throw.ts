/**
 * Every value, side by side, once all the promises have settled — none is left running when the call
 * throws.
 *
 * @param promises the promises, in order
 * @param several  the message of the AggregateError, given how many failed
 * @returns the values, in the order of the promises
 * @throws the error of the one that failed — an AggregateError when several did
 */
export async function allOrThrow<T>(promises: Promise<T>[], several: (failed: number) => string): Promise<T[]> {
  const settled = await Promise.allSettled(promises);
  const failures = settled.filter((one): one is PromiseRejectedResult => one.status === "rejected").map((one) => one.reason as unknown);
  if (failures.length === 1) {
    throw failures[0];
  }
  if (failures.length > 1) {
    throw new AggregateError(failures, several(failures.length));
  }
  return settled.map((one) => (one as PromiseFulfilledResult<T>).value);
}
