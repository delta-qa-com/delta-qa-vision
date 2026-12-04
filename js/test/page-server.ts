import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

/** A file of a site: its bytes, its type — none sent when absent — and its other headers. */
export interface SiteFile {
  body: string | Buffer;
  type?: string;
  status?: number;
  headers?: Record<string, string>;
  /** Answers instead of the body when the request does not carry this cookie (`name=value`). */
  needsCookie?: string;
  /** Answers 403 instead of the body when the request carries no `Referer`, as a site that refuses hotlinking. */
  needsReferer?: boolean;
  /** Answers the body once, then this status to every request after it, as a site that no longer serves it. */
  thenStatus?: number;
  /** Sends the body, then holds the response open until this promise settles, as a document still being received. */
  heldOpenUntil?: Promise<unknown>;
  /** Sends the body, then bytes without end until the client goes away, as a file larger than any limit. */
  endless?: boolean;
  /**
   * Runs before the answer, given the rank of this request of the path (1 for the first): the body, its
   * type, status and headers wait for it — no other option of the file applies.
   */
  before?: (rank: number) => Promise<unknown>;
}

/** A request the site received. */
export interface SiteRequest {
  path: string;
  headers: IncomingHttpHeaders;
}

/** A local site: each path answers its HTML, or its file, set at any time. */
export interface LocalSite {
  /** The root of the site, `http://127.0.0.1:<port>` — each site its own origin. */
  url: string;
  /** The HTML each path answers; a path absent here and in `files` answers 404. */
  pages: Map<string, string>;
  /** The files each path answers. */
  files: Map<string, SiteFile>;
  /** The requests received, in order. */
  requests: SiteRequest[];
  close(): Promise<void>;
}

/** Starts a site on a free port of 127.0.0.1: two sites are two origins. */
export async function startSite(): Promise<LocalSite> {
  const pages = new Map<string, string>();
  const files = new Map<string, SiteFile>();
  const requests: SiteRequest[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    requests.push({ path, headers: request.headers });
    const html = pages.get(path);
    if (html !== undefined) {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
      return;
    }
    const file = files.get(path);
    if (file === undefined) {
      response.writeHead(404, { "Content-Type": "text/plain" }).end("Not a page of this site");
      return;
    }
    if (file.before !== undefined) {
      const rank = requests.filter((asked) => asked.path === path).length;
      void file.before(rank).then(
        () => response.writeHead(file.status ?? 200, { ...(file.type === undefined ? {} : { "Content-Type": file.type }), ...file.headers }).end(file.body),
        (error: unknown) => response.destroy(error as Error),
      );
      return;
    }
    if (file.needsCookie !== undefined && !(request.headers.cookie ?? "").split("; ").includes(file.needsCookie)) {
      response.writeHead(403, { "Content-Type": "text/plain" }).end("No cookie, no file");
      return;
    }
    if (file.needsReferer === true && request.headers.referer === undefined) {
      response.writeHead(403, { "Content-Type": "text/plain" }).end("No referer, no file");
      return;
    }
    if (file.thenStatus !== undefined && requests.filter((asked) => asked.path === path).length > 1) {
      response.writeHead(file.thenStatus, { "Content-Type": "text/plain" }).end("Served once");
      return;
    }
    response.writeHead(file.status ?? 200, { ...(file.type === undefined ? {} : { "Content-Type": file.type }), ...file.headers });
    if (file.endless === true) {
      const chunk = Buffer.alloc(1 << 20);
      const pump = () => {
        while (!response.destroyed && response.write(chunk)) {
          // Written until the socket asks to wait: the next drain writes on.
        }
      };
      response.on("drain", pump);
      response.write(file.body);
      pump();
      return;
    }
    if (file.heldOpenUntil === undefined) {
      response.end(file.body);
      return;
    }
    response.write(file.body);
    void file.heldOpenUntil.finally(() => response.end());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    pages,
    files,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
