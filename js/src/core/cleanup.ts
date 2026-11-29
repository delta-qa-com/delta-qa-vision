/**
 * The failures of a cleanup that ran after another failure, attached to the error thrown: the error of
 * the work is the one thrown, never masked by the cleanup's.
 */
export interface WithSuppressed {
  /** Each failure of a cleanup that ran once the work had failed, in order. */
  readonly suppressed?: readonly unknown[];
}

/**
 * Runs `work`, then every cleanup in order, whatever happened — a cleanup that fails does not keep the
 * next ones from running.
 *
 * @returns the value of `work`
 * @throws the error of `work`, each failure of a cleanup attached to it ({@link WithSuppressed}); when
 *   `work` succeeded, the failure of the cleanup that failed — an AggregateError when several did
 */
export async function withCleanup<T>(work: () => Promise<T>, ...cleanups: readonly (() => Promise<void>)[]): Promise<T> {
  let value: T;
  try {
    value = await work();
  } catch (error) {
    throw await afterFailure(error, ...cleanups);
  }
  throwAll(await runAll(cleanups), (failed) => `${failed} cleanups failed`);
  return value;
}

/**
 * Runs every cleanup once `error` is thrown, then gives back the error to throw: `error` itself, each
 * failure of a cleanup attached to it ({@link WithSuppressed}).
 */
export async function afterFailure(error: unknown, ...cleanups: readonly (() => Promise<void>)[]): Promise<unknown> {
  return suppressing(error, await runAll(cleanups));
}

/** Throws the failure, when one failed — an AggregateError, `several` its message, when several did. */
export function throwAll(failures: readonly unknown[], several: (failed: number) => string): void {
  if (failures.length === 1) {
    throw failures[0];
  }
  if (failures.length > 1) {
    throw new AggregateError(failures, several(failures.length));
  }
}

/** Each failure of the cleanups, run one after the other, all of them. */
async function runAll(cleanups: readonly (() => Promise<void>)[]): Promise<unknown[]> {
  const failures: unknown[] = [];
  for (const cleanup of cleanups) {
    try {
      await cleanup();
    } catch (failure) {
      failures.push(failure);
    }
  }
  return failures;
}

/**
 * `error`, the failures that came after it attached ({@link WithSuppressed}); a value that is not an
 * object is wrapped with them in an AggregateError.
 */
export function suppressing(error: unknown, failures: readonly unknown[]): unknown {
  if (failures.length === 0) {
    return error;
  }
  if (typeof error !== "object" || error === null) {
    return new AggregateError([error, ...failures], `${String(error)} — then ${failures.length} more failure(s)`);
  }
  const before = (error as WithSuppressed).suppressed ?? [];
  Object.defineProperty(error, "suppressed", { value: [...before, ...failures], enumerable: true, configurable: true, writable: true });
  return error;
}
