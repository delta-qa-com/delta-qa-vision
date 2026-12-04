import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

/** A request the local gate received, as Delta-QA would read it. */
export interface Received {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  /** The JSON body, absent without one or for another type. */
  body?: unknown;
  /** The raw bytes of the body — empty without one. */
  bytes: Buffer;
}

/**
 * What the local gate answers: JSON (`body`), raw text (`text`), nothing until the client gives up
 * (`hang`), or its connection cut without an answer (`drop`), as a network that fails.
 */
export interface Answer {
  status: number;
  body?: unknown;
  text?: string;
  hang?: boolean;
  drop?: boolean;
}

/** A local HTTP server that plays the Vision gate: each request is answered by the handler. */
export interface LocalGate {
  /** The root of the server, as `DELTAQA_SERVER_URL` would give it. */
  url: string;
  /** The requests received, in order. */
  received: Received[];
  close(): Promise<void>;
}

/**
 * Starts a gate on a free port of 127.0.0.1.
 *
 * Postcondition: every request is recorded before its answer; a handler that throws answers 599, so the
 * test sees an unexpected request instead of a hanging one.
 */
export async function startGate(handler: (request: Received, rank: number) => Answer): Promise<LocalGate> {
  const received: Received[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const bytes = Buffer.concat(chunks);
      const json = bytes.length > 0 && (request.headers["content-type"] ?? "").startsWith("application/json");
      const entry: Received = {
        method: request.method ?? "",
        path: request.url ?? "",
        headers: request.headers,
        bytes,
        ...(json ? { body: JSON.parse(bytes.toString("utf8")) } : {}),
      };
      received.push(entry);
      let answer: Answer;
      try {
        answer = handler(entry, received.length - 1);
      } catch (error) {
        response.writeHead(599, { "Content-Type": "text/plain" }).end(String(error));
        return;
      }
      if (answer.hang) {
        return;
      }
      if (answer.drop) {
        request.socket.destroy();
        return;
      }
      if (answer.body !== undefined) {
        response.writeHead(answer.status, { "Content-Type": "application/json" }).end(JSON.stringify(answer.body));
      } else {
        response.writeHead(answer.status, { "Content-Type": "text/html" }).end(answer.text ?? "");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    received,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

/** The routes of a test, matched by `METHOD path`; a request on another route fails the test. */
export function routes(table: Record<string, (request: Received) => Answer>): (request: Received) => Answer {
  return (request) => {
    const route = table[`${request.method} ${request.path}`];
    if (!route) {
      throw new Error(`Unexpected request: ${request.method} ${request.path}`);
    }
    return route(request);
  };
}
