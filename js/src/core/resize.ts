import type { Size } from "./driver.js";

/** The longest wait for the page's `resize` event once its viewport was given a new size. */
export const RESIZE_TIMEOUT_MS = 10_000;

/** The page received no `resize` event once its viewport was given `size`: the size never applied. */
export function resizeTimedOut(size: Size, timeoutMs: number): Error {
  return new Error(
    `The page received no resize event within ${timeoutMs / 1000} s of its viewport set to ${size.width}×${size.height}: ` +
      "the size never applied to the page",
  );
}

/**
 * Waits for `resized`, at most `timeoutMs`.
 *
 * @throws Error naming the size when `resized` did not settle in time ({@link resizeTimedOut}); the
 *   failure of `resized` when it failed
 */
export async function withinResizeTimeout(size: Size, resized: Promise<unknown>, timeoutMs = RESIZE_TIMEOUT_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(resizeTimedOut(size, timeoutMs)), timeoutMs);
  });
  try {
    await Promise.race([resized, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}
