import type { SelectorSet } from "./contract.js";

/**
 * The port of the core to the browser of a test: what an adapter of a test framework (Playwright,
 * Puppeteer, Cypress, WebdriverIO, Selenium…) gives so that the core takes the page. The core decides
 * every step — which function of the capture script runs in which document, which command of
 * Chromium's protocol is sent, what is read outside the page —; an adapter only carries them, so that
 * two adapters send the same files for the same page.
 *
 * The capture happens in Chrome, Chromium or Edge only: an adapter in another browser answers
 * {@link PageDriver.browser} with its name, and the core refuses it before anything is taken.
 */
export interface PageDriver {
  /** The name of the test framework, as an error names it: `"Playwright"`. */
  readonly framework: string;
  /**
   * The window of the top document, as an expression of the main world of the page's target: what
   * Chromium's protocol evaluates in (`Runtime.evaluate`) — `globalThis` unless the page under test is a
   * frame of the framework's own page (Cypress).
   */
  readonly cdpRoot?: string;
  /**
   * The browser of the test: whether it is of Chromium's family (Chrome, Chromium, Edge, Electron),
   * and its name and version as the framework gives them, named by a refusal.
   */
  browser(): Promise<BrowserName>;
  /** The address of the top document. */
  url(): Promise<string>;
  /** The title of the top document. */
  title(): Promise<string>;
  /**
   * The documents of the page: the top one first, then each frame that received a document — a frame
   * without one (its address empty) is left out —, each with its depth (1 for a frame of the top
   * document). A frame of another origin is a document like the others: the adapter evaluates in it.
   */
  documents(): Promise<PageDocument[]>;
  /**
   * Evaluates `fn` in `document` with `args`: the function's source runs in the page, its value comes
   * back as JSON. A failure of the page script is thrown, never passed over.
   */
  evaluate<R>(document: PageDocument, fn: PageFunction, args: readonly unknown[]): Promise<R>;
  /** The live tag of a frame in its parent document — the handle of an element, until {@link release}. */
  hostOf(document: PageDocument): Promise<PageElement>;
  /** Evaluates `fn` on an element held, `element` its first parameter. */
  evaluateOn<R>(element: PageElement, fn: PageFunction, args: readonly unknown[]): Promise<R>;
  /** Lets an element held go. */
  release(element: PageElement): Promise<void>;
  /**
   * Waits until `document` has received its document (`domcontentloaded`), within the navigation
   * timeout of the test.
   *
   * @throws DocumentStillReceivingError when the document is still being received at the timeout
   */
  documentReceived(document: PageDocument): Promise<void>;
  /**
   * Waits until `document` has loaded (`load`: its document and the files it loads), within the
   * navigation timeout of the test — a page that navigated during a check is taken again once loaded.
   *
   * @throws DocumentStillReceivingError when the document is still loading at the timeout
   */
  documentLoaded(document: PageDocument): Promise<void>;
  /** Opens a session of Chromium's protocol on the target of the page — the top document's, never a frame's. */
  openCdp(): Promise<CdpSession>;
  /** The size of the viewport, in CSS points; `null` when the page has none to resize. */
  viewport(): Promise<Size | null>;
  /**
   * Resizes the viewport to `size`, then waits for the page's `resize` event: the layout its scripts
   * compute is the one of the new size. An unchanged size has no event to wait for.
   */
  resize(size: Size): Promise<void>;
  /**
   * The selector sets of the elements a zone of the test designates — a locator, a selector, the handle
   * of an element, as the framework names them —, built by `fn` in their own document.
   *
   * @returns the description of the zone, named by a refusal, and its sets: none for a handle of an
   *   element no longer in the page, `null` for an element of a frame
   * @throws TypeError when the zone is of another page
   */
  zoneSelectorSets(zone: unknown, kind: "ignore" | "check", fn: PageFunction): Promise<ZoneSets>;
  /**
   * The page changed under the call: its document was replaced, its frame left the page, or the handle
   * died with the old document — as the framework names it.
   */
  isPageChanging(error: unknown): boolean;
  /** The page, its context or its browser is closed — as the framework names it. */
  isClosed(error: unknown): boolean;
}

/** The browser of the test, as the framework names it. */
export interface BrowserName {
  /** Chrome, Chromium, Edge or Electron: the browsers Delta-QA takes a page in. */
  readonly chromium: boolean;
  /** Its name and version, as the framework gives them (`"firefox 135.0"`). */
  readonly name: string;
}

/** A document of the page: the top one, or the document of a frame. */
export interface PageDocument {
  /** The address of the document. */
  readonly url: string;
  /** 0 for the top document, 1 for a frame of it, and so on. */
  readonly depth: number;
}

/** An element of the page an adapter holds, opaque to the core. */
export type PageElement = object;

/**
 * A function the page evaluates: its parameters, then its body, which reads its arguments by them —
 * the source an adapter sends, never a function of the SDK's own.
 */
export interface PageFunction {
  readonly params: readonly string[];
  readonly body: string;
}

/** A session of Chromium's protocol on the page. */
export interface CdpSession {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void>;
}

/** A size of the page, in CSS points. */
export interface Size {
  readonly width: number;
  readonly height: number;
}

/** The selector sets of the elements of a zone. */
export interface ZoneSets {
  /** The zone as the test wrote it, named by a refusal. */
  readonly described: string;
  /** One per element designated, `null` for an element of a frame; empty when it designates none. */
  readonly sets: readonly (SelectorSet | null)[];
}
