import type { CdpSession, PageDocument, Size } from "../core/driver.js";
import { withCleanup } from "../core/cleanup.js";
import { DocumentStillReceivingError } from "../core/errors.js";
import { RESIZE_TIMEOUT_MS, withinResizeTimeout } from "../core/resize.js";

/**
 * What the adapters of the frameworks that hold a tree of frames share — Playwright, Puppeteer: a
 * document is a frame of the tree, evaluated where it is, a frame of another origin included.
 */

/** A frame of a framework's tree: its address — empty while no document arrived — and its parent. */
export interface TreeFrame {
  url(): string;
  parentFrame(): TreeFrame | null;
}

/** A document of the page and the frame of the framework that holds it. */
export interface FrameDocument<F> extends PageDocument {
  readonly frame: F;
}

/**
 * The documents of the page: the top frame first, then every frame that received a document, each
 * with its depth.
 */
export function frameDocuments<F extends TreeFrame>(top: F, frames: readonly F[]): FrameDocument<F>[] {
  const documents: FrameDocument<F>[] = [{ url: top.url(), depth: 0, frame: top }];
  for (const frame of frames) {
    if (frame === top || frame.url() === "") {
      // No document arrived in this frame: its reading would never answer, the page closed included.
      continue;
    }
    documents.push({ url: frame.url(), depth: depthOf(frame), frame });
  }
  return documents;
}

/** A page of a framework that holds a tree of frames. */
export interface TreePage<F extends TreeFrame> {
  url(): string;
  title(): Promise<string>;
  mainFrame(): F;
  frames(): F[];
}

/** What an adapter of a framework that holds a tree of frames reads of its page, the same way for each. */
export abstract class TreePageDriver<P extends TreePage<F>, F extends TreeFrame> {
  constructor(protected readonly page: P) {}

  async url(): Promise<string> {
    return this.page.url();
  }

  title(): Promise<string> {
    return this.page.title();
  }

  async documents(): Promise<PageDocument[]> {
    return frameDocuments(this.page.mainFrame(), this.page.frames());
  }
}

/** The frame of the framework that holds a document the adapter listed. */
export function frameOf<F>(document: PageDocument): F {
  return (document as FrameDocument<F>).frame;
}

/**
 * Waits until a frame has received its document, by the framework's own wait (`wait`), within the
 * navigation timeout of the test.
 *
 * @throws DocumentStillReceivingError when the framework's wait ran out (`TimeoutError`)
 */
export async function documentReceivedBy(frame: TreeFrame, wait: () => Promise<unknown>): Promise<void> {
  try {
    await wait();
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new DocumentStillReceivingError(frame.url(), error.message, { cause: error });
    }
    throw error;
  }
}

/** A session of Chromium's protocol a framework opened, as the core uses it. */
export function cdpSessionOf(session: { send(method: never, params?: never): Promise<unknown>; detach(): Promise<void> }): CdpSession {
  return {
    send: (method, params) => session.send(method as never, params as never),
    close: () => session.detach(),
  };
}

/** The watch of the page's next `resize` event, held in the page until {@link stop}. */
interface ResizeWatch {
  /** Settles `true` at the page's next `resize` event, `false` once stopped. */
  readonly done: Promise<boolean>;
  /** Takes the listener off the page and settles {@link done}. */
  stop(): void;
}

/** A handle of the page whose value is a {@link ResizeWatch}. */
interface ResizeListener {
  evaluate<R>(fn: (watch: ResizeWatch) => R | Promise<R>): Promise<unknown>;
  dispose(): Promise<void>;
}

/**
 * Resizes the viewport by `apply`, then waits for the page's `resize` event, at most
 * {@link RESIZE_TIMEOUT_MS}: the layout its scripts compute is the one of the new size. An unchanged
 * size has no event to wait for.
 *
 * Postcondition, on every path: the listener is off the page, its handle disposed.
 *
 * @param listen evaluates in the page the function given, and holds its value
 * @throws Error naming the size when the page received no `resize` event in time
 */
export async function resizeAndWait(
  current: Size | null,
  size: Size,
  listen: (fn: () => ResizeWatch) => Promise<ResizeListener>,
  apply: () => Promise<void>,
  timeoutMs = RESIZE_TIMEOUT_MS,
): Promise<void> {
  if (current !== null && current.width === size.width && current.height === size.height) {
    return;
  }
  const watch = await listen(() => {
    let settle: (resized: boolean) => void = () => {};
    const done = new Promise<boolean>((resolve) => {
      settle = resolve;
    });
    const resized = () => settle(true);
    window.addEventListener("resize", resized, { once: true });
    return {
      done,
      stop() {
        window.removeEventListener("resize", resized);
        settle(false);
      },
    };
  });
  await withCleanup(
    async () => {
      await apply();
      await withinResizeTimeout(size, watch.evaluate((listener) => listener.done), timeoutMs);
    },
    // Stopping settles the wait in the page: no evaluation is left running once the timeout threw.
    async () => {
      await watch.evaluate((listener) => listener.stop());
    },
    () => watch.dispose(),
  );
}

function depthOf(frame: TreeFrame): number {
  let hops = 0;
  for (let parent = frame.parentFrame(); parent !== null; parent = parent.parentFrame()) {
    hops++;
  }
  return hops;
}
