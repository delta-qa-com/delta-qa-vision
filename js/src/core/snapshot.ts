import { randomUUID } from "node:crypto";
import type { PageDocument, PageDriver, PageElement } from "./driver.js";
import { afterFailure, throwAll, withCleanup } from "./cleanup.js";
import { capture, captureOn, LOST_DRAWINGS_DECLARATION, type ReadFrame } from "./page-script.js";

/** A page as the test sees it, as Delta-QA receives it. */
export interface PageSnapshot {
  /** The address of the page. */
  readonly url: string;
  readonly title: string;
  /** The HTML of the page: the notes of the capture script, the web components, the frames written in. */
  readonly html: string;
  /** The style rules a script added and the HTML does not carry, one per line; empty without any. */
  readonly engineStyles: string;
  /**
   * Each canvas the browser refuses to read (content of another origin), not kept in the HTML — a
   * limit of the capture script —, then each WebGL canvas whose drawing is lost once shown (without
   * `preserveDrawingBuffer`), kept empty ({@link lostDrawings}); empty most often.
   */
  readonly unreadableCanvases: readonly string[];
}

/**
 * Takes the page, in this order:
 * note the state the HTML does not say in every document, read the frames, serialize the page with
 * its web components and write the frames into it, read the engine styles, then erase the notes in
 * every document. Every step is a function of the capture script.
 *
 * Postcondition, on every path, a failure included: the live page is the one the test left — notes
 * erased, frame marks taken off, handles released, no frame navigated. The first failure is thrown,
 * the failures of the cleanups after it attached to it (`suppressed`).
 *
 * @throws Error when the page refuses a reading — a page script failure is never passed over
 */
export async function takeSnapshot(driver: PageDriver): Promise<PageSnapshot> {
  // The WebGL contexts are held before any script of the SDK runs in the page: a context the page no
  // longer refers to lives as long as nothing collects it, and the session's hold keeps it.
  const contexts = await heldContexts(driver);
  return withCleanup(
    () =>
      // The notes are written inside the work whose cleanup erases them: a note written before a
      // document refused its own is erased all the same.
      withCleanup(
        async () => {
          const refused = (await noteEveryDocument(driver)).flat();
          const documents = await driver.documents();
          const top = topOf(documents);
          const unreadableCanvases = [...refused, ...(await contexts.lostDrawings())];
          const frames = await readFrames(driver, documents);
          const { url, title, html } = await withCleanup(
            async () => ({
              url: await driver.url(),
              title: await driver.title(),
              html: await driver.evaluate<string>(top, capture("serialize"), [frames.read]),
            }),
            frames.unmark,
          );
          const engineStyles = await driver.evaluate<string>(top, capture("engineStyles"), []);
          return { url, title, html, engineStyles, unreadableCanvases };
        },
        () => eraseNotes(driver),
      ),
    contexts.release,
  );
}

/** The top document of the page: the first one its adapter lists. */
export function topOf(documents: readonly PageDocument[]): PageDocument {
  const [top] = documents;
  if (top === undefined || top.depth !== 0) {
    throw new Error("The adapter listed no top document first: the page has none to take");
  }
  return top;
}

/** The WebGL contexts of the top document, held by a session of Chromium's protocol until {@link HeldContexts.release}. */
interface HeldContexts {
  /** The name of each canvas noted whose WebGL drawing is lost; called once the page is noted. */
  lostDrawings(): Promise<string[]>;
  release(): Promise<void>;
}

/**
 * The canvases noted whose WebGL drawing is lost: once shown, a context without
 * `preserveDrawingBuffer` reads empty, and the HTML sent cannot carry its drawing. The contexts are listed by Chromium's protocol
 * (`Runtime.queryObjects`, a walk of the page's heap), never by `getContext`, which would give a
 * context to a canvas that had none; `lostDrawings` of the capture script names them. The contexts of
 * the top document only, where its canvases are noted and where the protocol of every adapter reaches.
 * Without a canvas in the top document, nothing is walked: the walk would cost for nothing.
 */
/** The group of Chromium's protocol that holds the WebGL contexts listed, released once the page is taken. */
const HELD_CONTEXTS = "delta-qa-vision-held-contexts";

async function heldContexts(driver: PageDriver): Promise<HeldContexts> {
  const session = await driver.openCdp();
  try {
    // A bare expression, not the capture script: nothing of the SDK runs in the page before the walk.
    const root = driver.cdpRoot ?? "globalThis";
    const { result: canvas } = (await session.send("Runtime.evaluate", {
      expression: `${root}.document.querySelector('canvas') !== null`,
      returnByValue: true,
    })) as RemoteAnswer;
    const lists: string[] = [];
    if (canvas.value === true) {
      for (const type of ["WebGLRenderingContext", "WebGL2RenderingContext"]) {
        const { result } = (await session.send("Runtime.evaluate", { expression: `${root}.${type}?.prototype`, objectGroup: HELD_CONTEXTS })) as RemoteAnswer;
        if (result.objectId !== undefined) {
          const { objects } = (await session.send("Runtime.queryObjects", { prototypeObjectId: result.objectId, objectGroup: HELD_CONTEXTS })) as { objects: RemoteObject };
          lists.push(objects.objectId as string);
        }
      }
    }
    return {
      async lostDrawings() {
        const [first] = lists;
        if (first === undefined) {
          return [];
        }
        const named = (await session.send("Runtime.callFunctionOn", {
          objectId: first,
          functionDeclaration: LOST_DRAWINGS_DECLARATION,
          arguments: lists.map((objectId) => ({ objectId })),
          returnByValue: true,
        })) as RemoteAnswer;
        if (named.exceptionDetails !== undefined) {
          throw new Error(`The page refused to name its lost WebGL drawings: ${named.exceptionDetails.exception?.description ?? named.exceptionDetails.text}`);
        }
        return named.result.value as string[];
      },
      // The contexts stay held until their group is released: closing the session releases nothing
      // where the adapter shares the page's own session (WebDriver).
      async release() {
        await withCleanup(
          async () => {
            await session.send("Runtime.releaseObjectGroup", { objectGroup: HELD_CONTEXTS });
          },
          () => session.close(),
        );
      },
    };
  } catch (error) {
    throw await afterFailure(error, () => session.close());
  }
}

/** A value of the page as Chromium's protocol gives it. */
interface RemoteObject {
  readonly objectId?: string;
  readonly value?: unknown;
}

/** The answer of `Runtime.evaluate` or `Runtime.callFunctionOn`. */
interface RemoteAnswer {
  readonly result: RemoteObject;
  readonly exceptionDetails?: { readonly text: string; readonly exception?: { readonly description?: string } };
}

/**
 * Notes the state the HTML does not say in every document of the page, the top one first, by the
 * capture script: the script leaves a frame the note of its parent reaches, and a
 * frame of another origin is noted by its own document only — its HTML is read all the same, and a
 * value attribute its page mirrors from the typing would leave in clear. A frame the page is changing
 * (detached, navigating) is left as it is.
 */
async function noteEveryDocument(driver: PageDriver): Promise<string[][]> {
  const documents = await driver.documents();
  // The top document is told it is the top of the page under test: a test framework may hold it in a frame.
  const results = [await driver.evaluate<string[]>(topOf(documents), capture("note"), [true])];
  for (const document of documents.slice(1)) {
    try {
      results.push(await driver.evaluate<string[]>(document, capture("note"), []));
    } catch (error) {
      if (!driver.isPageChanging(error)) {
        throw error;
      }
    }
  }
  return results;
}

/**
 * Erases the notes in every document of the page, the top one first — each document, even once one
 * refused: a document never noted has nothing to erase. A frame the page is changing is left as it is.
 *
 * @throws the failure of the document that refused — an AggregateError when several did
 */
async function eraseNotes(driver: PageDriver): Promise<void> {
  const documents = await driver.documents();
  topOf(documents);
  const failures: unknown[] = [];
  for (const [index, document] of documents.entries()) {
    try {
      await driver.evaluate(document, capture("eraseNotes"), []);
    } catch (error) {
      if (index === 0 || !driver.isPageChanging(error)) {
        failures.push(error);
      }
    }
  }
  throwAll(failures, (failed) => `${failed} documents kept the notes of the capture script`);
}

/** The frames read, and their live tags marked until the page is serialized. */
interface Frames {
  readonly read: readonly ReadFrame[];
  unmark(): Promise<void>;
}

/**
 * Reads the HTML of every frame of the page, the deepest first, by the page's reading evaluated in the
 * frame, and marks its live tag: the adapter
 * evaluates in a frame of another origin too. A frame the page is changing (detached, navigating) is
 * left as it is.
 *
 * Postcondition, on every path: each handle of a frame tag not marked is released; when a reading
 * fails, each tag already marked is unmarked and released before the failure is thrown.
 */
async function readFrames(driver: PageDriver, documents: readonly PageDocument[]): Promise<Frames> {
  const read: ReadFrame[] = [];
  const marked: PageElement[] = [];
  const unmark = () => unmarkAll(driver, marked);
  const frames = documents.filter((document) => document.depth > 0).sort((a, b) => b.depth - a.depth);
  try {
    for (const frame of frames) {
      await readFrame(driver, frame, marked, read);
    }
  } catch (error) {
    throw await afterFailure(error, unmark);
  }
  return { read, unmark };
}

/** Reads one frame into `read` and marks its live tag, held in `marked`; a tag left unmarked is released. */
async function readFrame(driver: PageDriver, frame: PageDocument, marked: PageElement[], read: ReadFrame[]): Promise<void> {
  let element: PageElement;
  try {
    element = await driver.hostOf(frame);
  } catch (error) {
    if (driver.isPageChanging(error)) {
      return;
    }
    throw error;
  }
  let kept = false;
  await withCleanup(
    async () => {
      try {
        // The frame read as the page is (the inside of its web components, each <style> sheet as its scripts
        // left it), never by its source, which writes neither.
        const html = await driver.evaluate<string>(frame, capture("serialize"), [[]]);
        if (html === "") {
          return;
        }
        const mark = randomUUID();
        // An ATTRIBUTE navigates nothing — a srcdoc on the live frame would destroy its widget.
        await driver.evaluateOn(element, captureOn("markFrame"), [mark]);
        marked.push(element);
        kept = true;
        read.push({ mark, html, url: frame.url });
      } catch (error) {
        if (!driver.isPageChanging(error)) {
          throw error;
        }
      }
    },
    async () => {
      if (!kept) {
        await letGo(driver, element);
      }
    },
  );
}

/**
 * Takes the temporary mark off each frame tag, then releases it — each tag, even once one refused.
 *
 * @throws the failure of the tag that refused — an AggregateError when several did
 */
async function unmarkAll(driver: PageDriver, marked: readonly PageElement[]): Promise<void> {
  const failures: unknown[] = [];
  for (const element of marked) {
    try {
      await withCleanup(
        async () => {
          try {
            await driver.evaluateOn(element, captureOn("unmarkFrame"), []);
          } catch (error) {
            // The tag left the page with its document: it carries no mark the page shows.
            if (!driver.isPageChanging(error) && !driver.isClosed(error)) {
              throw error;
            }
          }
        },
        () => letGo(driver, element),
      );
    } catch (error) {
      failures.push(error);
    }
  }
  throwAll(failures, (failed) => `${failed} frame tags kept their temporary mark`);
}

/** Releases an element held; a handle that died with its document or its page has nothing left to release. */
async function letGo(driver: PageDriver, element: PageElement): Promise<void> {
  try {
    await driver.release(element);
  } catch (error) {
    if (!driver.isPageChanging(error) && !driver.isClosed(error)) {
      throw error;
    }
  }
}
