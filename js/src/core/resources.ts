import { createHash } from "node:crypto";
import { MAX_RESOURCE_BYTES, MAX_RESOURCES, type CitedResource } from "./contract.js";
import { MAX_PARALLEL_READS, mapBounded } from "./bounded.js";
import { afterFailure, withCleanup } from "./cleanup.js";
import type { CdpSession, PageDocument, PageDriver } from "./driver.js";
import { DocumentStillReceivingError, ResourceTooLargeError, ResourceUnreadableError } from "./errors.js";
import type { VisionGate } from "./gate.js";
import { capture, type Cited, type InPage, type PageEnvironment, type ReadSheet } from "./page-script.js";
import { topOf } from "./snapshot.js";

/**
 * The SHA-256 of bytes, lowercase hexadecimal — the form the gate compares, with
 * which Delta-QA recomputes the hash of a resource sent; `test/core/sha256.contract.test.ts` holds both
 * to the same vectors.
 */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * The type of the bytes sent (`PUT /resources/{sha256}`) of a resource neither the site nor the
 * browser typed: bytes, nothing more. The check cites it without a type, and Delta-QA types it by the
 * extension of its address.
 */
export const UNTYPED_BYTES = "application/octet-stream";

/** The type of the still image an animated image is sent as (`stills` of the capture script). */
export const ANIMATED_IMAGE_MESSAGE_TYPE = "image/svg+xml";

/** A resource the page cites, read: what the check cites of it, and its bytes. */
export interface ReadResource {
  /** The address the page cites. */
  readonly url: string;
  /**
   * The HTTP status of the response read again: 2xx — another one is not cited, and Delta-QA shows the
   * page without the file; `200` for the copy of the browser, a file the page shows.
   */
  readonly status: number;
  /**
   * The type of the response, without its parameters, in lowercase: the site's, else the one the
   * browser used; `undefined` without either, Delta-QA guessing it from the address.
   */
  readonly contentType: string | undefined;
  /** The bytes as they leave: an animated image frozen to its still image (`stills` of the capture script). */
  readonly bytes: Buffer;
  readonly sha256: string;
}

/** The resources of a page, read: those the check cites, and those no answer came for. */
export interface ReadResources {
  readonly resources: ReadResource[];
  /**
   * Each address the page cites that could not be reached — a dead domain, a refused connection:
   * neither sent nor cited, so that Delta-QA shows the page with the same hole the browser showed. In
   * the order found.
   */
  readonly unreachable: string[];
}

/**
 * Reads every resource the page cites, as the check is sent: in each document of the page, the
 * addresses its DOM and its style texts cite (`cited` of the capture script) and, from sheet to sheet,
 * the addresses the sheets read cite (`sheetsCited`); the rules an XML document keeps beside its HTML
 * (`engineStyles`) are read with those of the top document.
 *
 * An image or a font the browser received is read from its own copy ({@link browserView}): the bytes
 * the page shows — those a route of the test served, or those a site would refuse to a second request
 * (served once) —, and no request leaves. The rest — a sheet, a file the browser did not load — is read
 * again: of the document's origin, by the page itself (`fetch`: the browser's cache, the same cookies);
 * one the page cannot read — of another origin, redirected, or refused by the page (its Content
 * Security Policy) — outside the page, by the SDK ({@link readOutside}), with the cookies the browser
 * holds for its address, its user agent and the `Referer` the page would send. Nothing listens to the
 * network: when the launch opened does not matter. A copy waits until every document of the page has
 * received its document, within the navigation timeout of the test.
 *
 * Postcondition: each address once, in the order found; a copy of the browser is cited `200`; a
 * response read again other than 2xx, or an empty one, is not cited; an address no answer came for is
 * listed in `unreachable`, never cited. A frame the page is changing (detached, navigating) is
 * left, as `takeSnapshot` leaves it; the page itself navigating fails the reading, as it fails
 * `takeSnapshot`. At most {@link MAX_PARALLEL_READS} reads run at once; once one
 * fails, no read starts and the running ones settle before the session closes.
 *
 * @throws ResourceUnreadableError when a resource cannot be read for another reason than the network,
 *     the browser's copy included — a document still being received at the navigation timeout
 * @throws ResourceTooLargeError naming a resource read outside the page larger than Delta-QA admits,
 *     the reading stopped past the limit
 */
export async function readResources(driver: PageDriver, engineStyles: string): Promise<ReadResources> {
  const read = new Map<string, Read>();
  const tried = new Set<string>();
  const unreachable: string[] = [];
  const browser = await browserView(driver);
  return withCleanup(async () => {
    const documents = await driver.documents();
    const top = topOf(documents);
    const { userAgent } = await driver.evaluate<PageEnvironment>(top, capture("environment"), []);
    const outside = { session: browser.session, userAgent };
    for (const document of documents) {
      try {
        const cited = await driver.evaluate<Cited>(document, capture("cited"), [document.depth === 0 ? engineStyles : ""]);
        let next: readonly string[] = cited.urls;
        while (next.length > 0) {
          const fresh = [...new Set(next)].filter((url) => !tried.has(url));
          fresh.forEach((url) => tried.add(url));
          const answered = await readAll(driver, document, cited, fresh, browser, outside);
          unreachable.push(...answered.unreachable);
          const sheets: ReadSheet[] = [];
          for (const answer of answered.read) {
            const resource = typed(answer, browser.types);
            if (resource.contentType === "text/css") {
              sheets.push({ base64: resource.bytes.toString("base64"), contentType: answer.contentTypeHeader, url: resource.finalUrl });
            }
            read.set(resource.url, resource);
          }
          next = sheets.length === 0 ? [] : (await driver.evaluate<string[][]>(top, capture("sheetsCited"), [sheets])).flat();
        }
      } catch (error) {
        // The page itself replaced: what was read is of the old document, the caller takes it again.
        if (!driver.isPageChanging(error) || document.depth === 0) {
          throw error;
        }
      }
    }
    return { resources: await frozen(driver, top, [...read.values()]), unreachable };
  }, browser.close);
}

/**
 * Each resource as it leaves: an animated image — told by its bytes, never by its type — frozen
 * (`stills` of the capture script), a still image in SVG at its dimensions in its place, so that
 * Delta-QA compares the same page at every launch; any other as it is. Only the resources whose first bytes may be an animated image
 * (`mayBeAnimated`) go back to the page whole.
 */
async function frozen(driver: PageDriver, top: PageDocument, read: readonly Read[]): Promise<ReadResource[]> {
  const head = await driver.evaluate<number>(top, capture("headBytes"), []);
  const may =
    read.length === 0 ? [] : await driver.evaluate<boolean[]>(top, capture("mayBeAnimated"), [read.map(({ bytes }) => bytes.subarray(0, head).toString("base64"))]);
  const candidates = read.filter((_, index) => may[index] === true);
  const stills =
    candidates.length === 0 ? [] : await driver.evaluate<(string | null)[]>(top, capture("stills"), [candidates.map(({ bytes }) => bytes.toString("base64"))]);
  const stillOf = new Map(candidates.map((resource, index) => [resource, stills[index] ?? null]));
  return read.map((resource) => {
    const svg = stillOf.get(resource) ?? null;
    const bytes = svg === null ? resource.bytes : Buffer.from(svg, "utf8");
    const contentType = svg === null ? resource.contentType : ANIMATED_IMAGE_MESSAGE_TYPE;
    return { url: resource.url, status: resource.status, contentType, bytes, sha256: sha256Hex(bytes) };
  });
}

/**
 * Sends to Delta-QA the resources it lacks: declares every hash in one request, then sends
 * each missing one, one per request, in the order declared.
 *
 * Precondition: at most {@link MAX_RESOURCES} resources, each at most {@link MAX_RESOURCE_BYTES}.
 * Postcondition: Delta-QA holds every resource; nothing is declared without a resource.
 *
 * @returns how many resources were sent — none when the workspace held them all
 * @throws ResourceTooLargeError naming the resource, before anything is sent
 * @throws DeltaQaApiError when Delta-QA refuses a request; the refusal of a resource names its address
 */
export async function sendMissingResources(gate: VisionGate, resources: readonly ReadResource[]): Promise<number> {
  if (resources.length === 0) {
    return 0;
  }
  if (resources.length > MAX_RESOURCES) {
    throw new RangeError(`The page cites ${resources.length} resources, more than the ${MAX_RESOURCES} a check admits`);
  }
  const byHash = new Map<string, ReadResource>();
  for (const resource of resources) {
    if (resource.bytes.length > MAX_RESOURCE_BYTES) {
      throw new ResourceTooLargeError(resource.url, resource.bytes.length, MAX_RESOURCE_BYTES);
    }
    if (!byHash.has(resource.sha256)) {
      byHash.set(resource.sha256, resource);
    }
  }
  const { sha256: missing } = await gate.declareResources({ sha256: [...byHash.keys()] });
  for (const hash of missing) {
    const resource = byHash.get(hash);
    if (resource === undefined) {
      throw new Error(`Delta-QA answered a missing hash the SDK did not declare: ${hash}`);
    }
    await gate.sendResource(hash, resource.contentType ?? UNTYPED_BYTES, resource.bytes, resource.url);
  }
  return missing.length;
}

/**
 * What a check cites of a resource read: its request — a GET without a body —, its type when one is
 * known (omitted otherwise, never empty), and its hash.
 */
export function citedResource(resource: ReadResource): CitedResource {
  return {
    url: resource.url,
    method: "GET",
    requestBodyHash: "",
    status: resource.status,
    ...(resource.contentType === undefined ? {} : { contentType: resource.contentType }),
    sha256: resource.sha256,
  };
}

/** A resource read, typed, and the address its response came from — what the relative addresses of a sheet resolve against. */
interface Read {
  readonly url: string;
  readonly finalUrl: string;
  readonly status: number;
  readonly contentType: string | undefined;
  readonly bytes: Buffer;
}

/** A response read, its `Content-Type` as the site sent it — `""` when none, its parameters kept. */
interface Answered extends Omit<Read, "contentType"> {
  readonly contentTypeHeader: string;
}

/** The type of a response: the site's, else the one the browser used, else none. */
function typed(answer: Answered, types: ReadonlyMap<string, string>): Read & { readonly contentTypeHeader: string } {
  const fromSite = baseType(answer.contentTypeHeader);
  const contentType = fromSite !== "" ? fromSite : (types.get(answer.url) ?? types.get(answer.finalUrl));
  return { ...answer, contentType };
}

/** A `Content-Type` without its parameters, in lowercase. */
function baseType(header: string): string {
  return (header.split(";")[0] ?? "").trim().toLowerCase();
}

/**
 * What the browser holds of the page, read on the resource tree of Chromium (`Page.getResourceTree`):
 * the tree is the browser's, nothing listens to the network. The tree of
 * the page's target: a frame of another site, in its own process, keeps its tree to itself, and its
 * files are read again — in every adapter alike.
 */
interface BrowserView {
  /** The session of Chromium's protocol on the page, until {@link BrowserView.close}. */
  readonly session: CdpSession;
  /**
   * The types the browser used for the resources its frames loaded (`mimeType`). Read before the SDK
   * reads a resource, and kept for the page: a `fetch` of the page takes the address out of the tree,
   * and the next check of the same page would no longer find it.
   */
  readonly types: ReadonlyMap<string, string>;
  /**
   * The bytes the browser holds for an image or a font it received at this address
   * (`Page.getResourceContent`) — the ones the page shows, read without any request —, or `undefined`
   * when it holds none: never loaded, failed, or kept without its body (an error page in place of an
   * image). The first copy waits until every document has been received ({@link documentsReceived}).
   *
   * @throws ResourceUnreadableError when a document is still being received at the navigation
   *     timeout, when the browser refuses its copy for another reason, or gives it as text
   */
  copyOf(url: string): Promise<Buffer | undefined>;
  close(): Promise<void>;
}

/**
 * The kinds of the resource tree whose copy the browser gives as its bytes, the ones received: an
 * image, a font. Reading a copy makes Chromium ask the site again for every sheet of the document
 * (`InspectorResourceContentLoader`, outside the page's routes, unseen by the test framework), and the
 * copy of a sheet is that second answer, decoded: a sheet is read again, never copied.
 */
const COPIED = new Set(["Image", "Font"]);

/** Opens the view of what the browser holds of the page — a session of Chromium's protocol, until {@link BrowserView.close}. */
async function browserView(driver: PageDriver): Promise<BrowserView> {
  const types = TYPES_SEEN.get(driver) ?? new Map<string, string>();
  TYPES_SEEN.set(driver, types);
  const held = new Map<string, { readonly frameId: string; readonly url: string }>();
  const session = await driver.openCdp();
  try {
    const { frameTree } = (await session.send("Page.getResourceTree")) as { frameTree: ResourceTree };
    const walk = (tree: ResourceTree): void => {
      for (const resource of tree.resources) {
        const address = withoutFragment(resource.url);
        const type = baseType(resource.mimeType);
        if (type !== "") {
          types.set(address, type);
        }
        if (COPIED.has(resource.type) && resource.failed !== true && resource.canceled !== true && !held.has(address)) {
          held.set(address, { frameId: tree.frame.id, url: resource.url });
        }
      }
      tree.childFrames?.forEach(walk);
    };
    walk(frameTree);
  } catch (error) {
    throw await afterFailure(error, () => session.close());
  }
  let received: Promise<void> | undefined;
  let enabled: Promise<unknown> | undefined;
  return {
    session,
    types,
    async copyOf(url) {
      const where = held.get(url);
      if (where === undefined) {
        return undefined;
      }
      // Chromium answers a copy once it has read again every document of the page, which waits for the
      // end of one still being received: the copies wait for the documents, within the navigation timeout.
      received ??= documentsReceived(driver, url);
      await received;
      let content: { content: string; base64Encoded: boolean };
      try {
        // The page agent of this session answers the contents once enabled; the page sees nothing of it.
        // Never disabled after: the Selenium adapter shares ChromeDriver's own session, whose driver
        // needs the Page domain enabled.
        enabled ??= session.send("Page.enable");
        await enabled;
        content = (await session.send("Page.getResourceContent", { frameId: where.frameId, url: where.url })) as typeof content;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (NO_COPY.test(message)) {
          return undefined;
        }
        throw new ResourceUnreadableError(url, `the browser's copy could not be read — ${message}`, { cause: error });
      }
      if (!content.base64Encoded) {
        throw new ResourceUnreadableError(url, "the browser gave its copy as text, not as the bytes it received");
      }
      return Buffer.from(content.content, "base64");
    },
    close: () => session.close(),
  };
}

/**
 * Waits until every document of the page has been received (`domcontentloaded`, the framework's
 * lifecycle, never the page's own `performance`, which a fake clock replaces): asked sooner,
 * `Page.getResourceContent` waits for the end of the document, without any bound. A document whose
 * parsing a script of its own holds is waited for too, though received. A document leaving the page is
 * not waited for.
 *
 * @param url the resource whose copy is asked, named by the failure
 * @throws ResourceUnreadableError naming the frame still receiving its document at the navigation
 *     timeout of the test
 */
async function documentsReceived(driver: PageDriver, url: string): Promise<void> {
  for (const document of await driver.documents()) {
    try {
      await driver.documentReceived(document);
    } catch (error) {
      if (driver.isPageChanging(error)) {
        continue;
      }
      if (error instanceof DocumentStillReceivingError) {
        throw new ResourceUnreadableError(
          url,
          `the browser gives its copy once every document of the page is received, and the frame ${error.documentUrl} ` +
            `was still receiving its document at the navigation timeout — ${error.message}`,
          { cause: error },
        );
      }
      throw error;
    }
  }
}

/**
 * The answers of `Page.getResourceContent` that say the browser keeps no body for the address — an image
 * whose response was an error page, a resource gone from its cache —, as Chromium words them.
 */
const NO_COPY = /Content unavailable|No resource with given URL found/;

/** The types the browser used, by page, as read at its checks. */
const TYPES_SEEN = new WeakMap<PageDriver, Map<string, string>>();

/** A frame of the resource tree of Chromium, as `Page.getResourceTree` gives it. */
interface ResourceTree {
  readonly frame: { readonly id: string };
  readonly resources: readonly {
    readonly url: string;
    readonly type: string;
    readonly mimeType: string;
    readonly failed?: boolean;
    readonly canceled?: boolean;
  }[];
  readonly childFrames?: readonly ResourceTree[];
}

function withoutFragment(url: string): string {
  if (!URL.canParse(url)) {
    return url;
  }
  const parsed = new URL(url);
  parsed.hash = "";
  return parsed.href;
}

/** What a round of reading gave: the responses, and the addresses no answer came for. */
interface Round {
  readonly read: Answered[];
  readonly unreachable: string[];
}

/** What reads outside the page: the session that gives the browser's cookies, and the browser's user agent. */
interface Outside {
  readonly session: CdpSession;
  readonly userAgent: string;
}

/**
 * Reads addresses cited by a document: those the browser holds from its copy, the others of the
 * document's origin by its own `fetch`, the rest outside the page.
 */
async function readAll(
  driver: PageDriver,
  document: PageDocument,
  cited: Cited,
  urls: readonly string[],
  browser: BrowserView,
  outside: Outside,
): Promise<Round> {
  const read: (Answered | undefined)[] = [];
  const readAgain: string[] = [];
  const copies = await mapBounded(urls, MAX_PARALLEL_READS, (url) => browser.copyOf(url));
  copies.forEach((bytes, index) => {
    const url = urls[index] as string;
    if (bytes === undefined) {
      readAgain.push(url);
    } else {
      // Its type is the one the browser used ({@link typed}); its status, the one of a file the page shows.
      read.push(kept(url, url, 200, "", bytes));
    }
  });
  const ownOrigin = readAgain.filter((url) => new URL(url).origin === cited.origin);
  const byRequest = readAgain.filter((url) => new URL(url).origin !== cited.origin);
  const unreachable: string[] = [];
  const inPage = ownOrigin.length === 0 ? [] : await driver.evaluate<InPage[]>(document, capture("readInPage"), [ownOrigin]);
  for (const answer of inPage) {
    if ("failure" in answer) {
      throw new ResourceUnreadableError(answer.url, `the page's fetch failed — ${answer.failure}`);
    }
    if ("refused" in answer) {
      // Refused by the page — its Content Security Policy (connect-src) or the network, one TypeError for
      // both: the SDK's request, outside the page's policy, reads it or says that no answer came.
      byRequest.push(answer.url);
      continue;
    }
    if ("redirected" in answer) {
      // Redirected: the page's fetch cannot follow a redirection to another origin; the SDK's can.
      byRequest.push(answer.url);
      continue;
    }
    read.push(kept(answer.url, answer.url, answer.status, answer.contentType, Buffer.from(answer.base64, "base64")));
  }
  const answers = await mapBounded(byRequest, MAX_PARALLEL_READS, (url) => readOutside(outside, url, cited.url));
  answers.forEach((answer, index) => {
    if (answer === UNREACHABLE) {
      unreachable.push(byRequest[index] as string);
    } else {
      read.push(answer);
    }
  });
  return { read: read.filter((resource): resource is Answered => resource !== undefined), unreachable };
}

/** No answer came: the network said so before any response. */
const UNREACHABLE = Symbol("unreachable");

/**
 * The failures of the SDK's request that say no answer came — the name resolution, the connection,
 * the TLS handshake — as Node names them. Any other failure is not a hole of the page: it fails the check.
 */
const NO_ANSWER =
  /\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|EPIPE|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT)\b|socket hang up|other side closed|certificate|CERT_|SSL routines|ERR_SSL_|ERR_TLS_/i;

/** The most redirections followed, as a browser follows them (the redirect count of the Fetch standard). */
const MAX_REDIRECTIONS = 20;

/** The longest wait for one response read outside the page. */
const OUTSIDE_TIMEOUT_MS = 30_000;

/**
 * Reads an address outside the page, as the browser would ask for it: with the cookies the browser
 * holds for each address of the way (`Network.getCookies`, the HttpOnly ones included), its user agent,
 * and the `Referer` of its default policy (`strict-origin-when-cross-origin`); its redirections
 * followed, up to {@link MAX_REDIRECTIONS}, the cookies read again at each.
 *
 * @param referrer the address of the document that cites it
 * @returns the response, `undefined` when it is not one the check cites, or {@link UNREACHABLE}
 * @throws ResourceUnreadableError when the request fails for another reason than the network
 * @throws ResourceTooLargeError when its body is larger than Delta-QA admits, read no further
 */
async function readOutside(outside: Outside, url: string, referrer: string): Promise<Answered | undefined | typeof UNREACHABLE> {
  let address = url;
  for (let redirections = 0; redirections <= MAX_REDIRECTIONS; redirections++) {
    let response: Response;
    let bytes: Buffer;
    try {
      const headers: Record<string, string> = { "user-agent": outside.userAgent };
      const cookie = await cookieHeader(outside.session, address);
      if (cookie !== "") {
        headers["cookie"] = cookie;
      }
      const referer = refererOf(referrer, address);
      if (referer !== undefined) {
        headers["referer"] = referer;
      }
      response = await fetch(address, { method: "GET", headers, redirect: "manual", signal: AbortSignal.timeout(OUTSIDE_TIMEOUT_MS) });
      const location = response.headers.get("location");
      if (REDIRECTIONS.has(response.status) && location !== null) {
        await response.body?.cancel();
        address = new URL(location, address).href;
        continue;
      }
      bytes = await bodyOf(response, url);
    } catch (error) {
      if (error instanceof ResourceUnreadableError || error instanceof ResourceTooLargeError) {
        throw error;
      }
      const message = failureText(error);
      if (NO_ANSWER.test(message)) {
        return UNREACHABLE;
      }
      throw new ResourceUnreadableError(url, `the SDK's request failed — ${message}`, { cause: error });
    }
    return kept(url, address, response.status, response.headers.get("content-type") ?? "", bytes);
  }
  throw new ResourceUnreadableError(url, `more than ${MAX_REDIRECTIONS} redirections, the last to ${address}`);
}

/**
 * The body of a response the check may cite, read up to {@link MAX_RESOURCE_BYTES}; the body of a
 * response the check does not cite (not 2xx) is not read.
 *
 * @param url the address the page cites, named by the failure
 * @throws ResourceTooLargeError as soon as the body is known larger than Delta-QA admits: by its
 *     `Content-Length`, or past the limit while it is read — the rest is not read
 */
async function bodyOf(response: Response, url: string): Promise<Buffer> {
  if (response.status < 200 || response.status >= 300 || response.body === null) {
    await response.body?.cancel();
    return Buffer.alloc(0);
  }
  const declared = Number(response.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > MAX_RESOURCE_BYTES) {
    await response.body.cancel();
    throw new ResourceTooLargeError(url, declared, MAX_RESOURCE_BYTES);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return Buffer.concat(chunks, total);
    }
    total += value.byteLength;
    if (total > MAX_RESOURCE_BYTES) {
      await reader.cancel();
      throw new ResourceTooLargeError(url, total, MAX_RESOURCE_BYTES);
    }
    chunks.push(value);
  }
}

/** The statuses of a redirection a browser follows. */
const REDIRECTIONS = new Set([301, 302, 303, 307, 308]);

/**
 * The `Cookie` header the browser would send to `address`: the cookies it holds for it, the longest
 * path first (RFC 6265 § 5.4), then by name — Chromium's protocol gives them in no stable order, and
 * every SDK sends the same header.
 */
async function cookieHeader(session: CdpSession, address: string): Promise<string> {
  const { cookies } = (await session.send("Network.getCookies", { urls: [address] })) as {
    cookies: readonly { name: string; value: string; path: string }[];
  };
  return [...cookies]
    .sort((a, b) => b.path.length - a.path.length || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map(({ name, value }) => (name === "" ? value : `${name}=${value}`))
    .join("; ");
}

/**
 * The `Referer` the browser sends by its default policy (`strict-origin-when-cross-origin`): the address
 * of the document, without its fragment, to its own origin; its origin alone to another; none from
 * `https:` to `http:`, nor from a document without an address of the network.
 */
export function refererOf(documentUrl: string, target: string): string | undefined {
  if (!URL.canParse(documentUrl)) {
    return undefined;
  }
  const from = new URL(documentUrl);
  const to = new URL(target);
  if ((from.protocol !== "http:" && from.protocol !== "https:") || (from.protocol === "https:" && to.protocol === "http:")) {
    return undefined;
  }
  if (from.origin === to.origin) {
    from.hash = "";
    return from.href;
  }
  return `${from.origin}/`;
}

/** The text of a failure and of its causes, where Node names the network's code. */
function failureText(error: unknown): string {
  const parts: string[] = [];
  for (let current: unknown = error; current !== undefined && current !== null && parts.length < 5; ) {
    if (current instanceof Error) {
      const code = (current as Error & { code?: unknown }).code;
      parts.push(typeof code === "string" ? `${current.message} (${code})` : current.message);
      current = current.cause;
    } else {
      parts.push(String(current));
      break;
    }
  }
  return parts.join(" — ");
}

/** The response read, or nothing when it is not one the check cites (not 2xx, or empty). */
function kept(url: string, finalUrl: string, status: number, contentTypeHeader: string, bytes: Buffer): Answered | undefined {
  if (status < 200 || status >= 300 || bytes.length === 0) {
    return undefined;
  }
  return { url, finalUrl, status, contentTypeHeader, bytes };
}
