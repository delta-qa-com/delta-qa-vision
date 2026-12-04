import { describe, expect, it } from "vitest";
import type { CdpSession, PageDocument, PageDriver, PageElement, PageFunction, Size, ZoneSets } from "../../src/core/driver.js";
import type { WithSuppressed } from "../../src/core/cleanup.js";
import { UnsupportedBrowserError } from "../../src/core/errors.js";
import { readEnvironment } from "../../src/core/environment.js";
import { takeSnapshot } from "../../src/core/snapshot.js";

/**
 * The core decides every step of the capture; an adapter only carries them. Each adapter — of any
 * language — plays these steps in this order, which a fake adapter records here: the same in every
 * SDK. On a failure, the steps that give the page back still run: the notes erased, the frame tags
 * unmarked, every handle released.
 */
const TOP: PageDocument = { url: "https://shop.example/cart", depth: 0 };
const FRAME: PageDocument = { url: "https://pay.example/widget", depth: 1 };
const NESTED: PageDocument = { url: "https://pay.example/inner", depth: 2 };

/** The name of the capture script's function a page function calls. */
function called(fn: PageFunction): string {
  return /return DeltaQaCapture\.(\w+)\.apply/.exec(fn.body)?.[1] ?? "?";
}

/** The failure of a document the page is changing, as the fake adapter names it. */
const PAGE_CHANGING = "page changing";

class RecordingDriver implements PageDriver {
  readonly framework = "Fake";
  readonly calls: string[] = [];

  constructor(
    private readonly documentsOfPage: readonly PageDocument[],
    private readonly answers: Readonly<Record<string, unknown>> = {},
    private readonly inChromium = true,
    /** The calls that fail, by the name they are recorded under, and their failure. */
    private readonly failures: Readonly<Record<string, Error>> = {},
  ) {}

  /** Records the call; throws its failure when it has one. */
  #record(call: string): void {
    this.calls.push(call);
    const failure = this.failures[call];
    if (failure !== undefined) {
      throw failure;
    }
  }

  async browser() {
    return { chromium: this.inChromium, name: this.inChromium ? "chrome 158" : "firefox 135.0" };
  }
  async url() {
    return TOP.url;
  }
  async title() {
    return "Cart";
  }
  async documents() {
    return [...this.documentsOfPage];
  }
  async evaluate<R>(document: PageDocument, fn: PageFunction): Promise<R> {
    const name = called(fn);
    this.#record(`${name} @${document.depth}`);
    return (this.answers[name] ?? (name === "note" ? [] : "")) as R;
  }
  async hostOf(document: PageDocument): Promise<PageElement> {
    this.#record(`hostOf @${document.depth}`);
    return { host: document.depth };
  }
  async evaluateOn<R>(element: PageElement, fn: PageFunction): Promise<R> {
    this.#record(`${/DeltaQaCapture\.(\w+)/.exec(fn.body)?.[1] ?? "?"} on @${(element as { host: number }).host}`);
    return undefined as R;
  }
  async release(element: PageElement) {
    this.#record(`release @${(element as { host: number }).host}`);
  }
  async documentReceived() {}
  async documentLoaded() {}
  async openCdp(): Promise<CdpSession> {
    this.calls.push("openCdp");
    return {
      send: async (method) => {
        this.calls.push(`cdp ${method}`);
        return { result: { value: false } };
      },
      close: async () => {
        this.calls.push("closeCdp");
      },
    };
  }
  async viewport(): Promise<Size | null> {
    return { width: 1280, height: 720 };
  }
  async resize() {}
  async zoneSelectorSets(): Promise<ZoneSets> {
    return { described: "zone", sets: [] };
  }
  isPageChanging(error: unknown) {
    return error instanceof Error && error.message === PAGE_CHANGING;
  }
  isClosed() {
    return false;
  }
}

describe("the steps of a capture, the same in every adapter", () => {
  it("takes the page in this order: contexts held, notes in every document, frames deepest first, the page, its styles, notes erased", async () => {
    const driver = new RecordingDriver([TOP, FRAME, NESTED], { serialize: "<html></html>" });

    await takeSnapshot(driver);

    expect(driver.calls).toEqual([
      "openCdp",
      "cdp Runtime.evaluate",
      "note @0",
      "note @1",
      "note @2",
      "hostOf @2",
      "serialize @2",
      "markFrame on @2",
      "hostOf @1",
      "serialize @1",
      "markFrame on @1",
      "serialize @0",
      "unmarkFrame on @2",
      "release @2",
      "unmarkFrame on @1",
      "release @1",
      "engineStyles @0",
      "eraseNotes @0",
      "eraseNotes @1",
      "eraseNotes @2",
      "cdp Runtime.releaseObjectGroup",
      "closeCdp",
    ]);
  });

  it("a frame that refuses its reading once another is marked: the mark taken off, every handle released, the notes erased, the failure thrown", async () => {
    const refused = new Error("the frame refused its reading");
    const driver = new RecordingDriver([TOP, FRAME, NESTED], { serialize: "<html></html>" }, true, { "serialize @1": refused });

    await expect(takeSnapshot(driver)).rejects.toBe(refused);

    expect(driver.calls).toEqual([
      "openCdp",
      "cdp Runtime.evaluate",
      "note @0",
      "note @1",
      "note @2",
      "hostOf @2",
      "serialize @2",
      "markFrame on @2",
      "hostOf @1",
      "serialize @1",
      "release @1",
      "unmarkFrame on @2",
      "release @2",
      "eraseNotes @0",
      "eraseNotes @1",
      "eraseNotes @2",
      "cdp Runtime.releaseObjectGroup",
      "closeCdp",
    ]);
  });

  it("a frame the page is changing is left, its handle released", async () => {
    const driver = new RecordingDriver([TOP, FRAME], { serialize: "<html></html>" }, true, { "serialize @1": new Error(PAGE_CHANGING) });

    await takeSnapshot(driver);

    expect(driver.calls).toContain("release @1");
    expect(driver.calls).not.toContain("markFrame on @1");
  });

  it("a document that refuses its note: the notes already written are erased, in every document", async () => {
    const refused = new Error("the frame refused its note");
    const driver = new RecordingDriver([TOP, FRAME, NESTED], {}, true, { "note @1": refused });

    await expect(takeSnapshot(driver)).rejects.toBe(refused);

    expect(driver.calls).toEqual([
      "openCdp",
      "cdp Runtime.evaluate",
      "note @0",
      "note @1",
      "eraseNotes @0",
      "eraseNotes @1",
      "eraseNotes @2",
      "cdp Runtime.releaseObjectGroup",
      "closeCdp",
    ]);
  });

  it("a cleanup that fails after a failure is attached to it, never masks it, and the cleanups after it still run", async () => {
    const refused = new Error("the frame refused its reading");
    const unmark = new Error("the tag kept its mark");
    const driver = new RecordingDriver([TOP, FRAME, NESTED], { serialize: "<html></html>" }, true, { "serialize @1": refused, "unmarkFrame on @2": unmark });

    const failure = await takeSnapshot(driver).catch((error: unknown) => error);

    expect(failure).toBe(refused);
    expect((failure as WithSuppressed).suppressed).toEqual([unmark]);
    expect(driver.calls).toEqual(expect.arrayContaining(["release @2", "eraseNotes @2", "closeCdp"]));
  });

  it("a page that refuses its serialization: every frame tag unmarked and released before the failure is thrown", async () => {
    const refused = new Error("the page refused its serialization");
    const driver = new RecordingDriver([TOP, FRAME], { serialize: "<html></html>" }, true, { "serialize @0": refused });

    await expect(takeSnapshot(driver)).rejects.toBe(refused);

    expect(driver.calls.slice(driver.calls.indexOf("serialize @0"))).toEqual([
      "serialize @0",
      "unmarkFrame on @1",
      "release @1",
      "eraseNotes @0",
      "eraseNotes @1",
      "cdp Runtime.releaseObjectGroup",
      "closeCdp",
    ]);
  });

  it("a browser that is not of Chromium's family is refused before the page is read", async () => {
    const driver = new RecordingDriver([TOP], {}, false);

    await expect(readEnvironment(driver)).rejects.toBeInstanceOf(UnsupportedBrowserError);
    expect(driver.calls).toEqual([]);
  });
});
