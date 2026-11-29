import type { Check, CheckRequest, DeclareResourcesRequest, ErrorBody, Launch, LaunchResult, MissingResources, OpenLaunchRequest } from "./contract.js";
import { DeltaQaApiError, DeltaQaUnreachableError } from "./errors.js";
import { readApiKey, readServerUrl, type Env } from "./settings.js";

/** The path of the Vision API v1, under the root of the server. */
export const API_PATH = "/api/vision/v1";

/** What stands for the key in a text the SDK shows. */
const KEY_SHOWN_AS = "[API key]";

/**
 * The Vision gate of one Delta-QA server, reached with the API key of one workspace: one method per
 * route of `openapi/v1.yaml` the SDK calls, over the `fetch` of Node.
 *
 * Invariant: the key leaves only in the `Authorization` header — it is a private field, out of
 * `inspect` and `JSON.stringify`, and taken out of every text an error shows.
 * Postcondition of each method: the answer read, or a throw — a {@link DeltaQaApiError} for a refusal,
 * a {@link DeltaQaUnreachableError} when no answer came; an aborted `signal` throws its own reason.
 */
/** The longest a request of the gate waits for its whole answer, as in every SDK. */
const CALL_TIMEOUT_MS = 300_000;

export class VisionGate {
  readonly #apiKey: string;

  /**
   * @param serverUrl the root of the server, without a trailing slash
   * @param apiKey a key of the workspace, as {@link readApiKey} reads it
   */
  constructor(
    readonly serverUrl: string,
    apiKey: string,
  ) {
    this.#apiKey = apiKey;
  }

  /**
   * The gate the environment names: the key of {@link readApiKey}, the server of {@link readServerUrl}.
   *
   * @throws DeltaQaConfigurationError naming the variable to set
   */
  static fromEnvironment(env: Env = process.env): VisionGate {
    return new VisionGate(readServerUrl(env), readApiKey(env));
  }

  /** `POST /launches`: opens a launch of a Vision test, in an environment, under a branch. */
  async openLaunch(request: OpenLaunchRequest): Promise<Launch> {
    return this.#json(await this.#call("POST", "/launches", { json: request }));
  }

  /** `POST /resources/missing`: the hashes declared that the workspace lacks, in the order declared — those to send. */
  async declareResources(request: DeclareResourcesRequest): Promise<MissingResources> {
    return this.#json(await this.#call("POST", "/resources/missing", { json: request }));
  }

  /**
   * `PUT /resources/{sha256}`: sends the raw bytes of a resource; Delta-QA recomputes their hash.
   *
   * @param url the address the resource was read at — named by a refusal, never sent
   */
  async sendResource(sha256: string, contentType: string, bytes: Uint8Array, url: string): Promise<void> {
    await this.#call("PUT", `/resources/${encodeURIComponent(sha256)}`, { bytes, contentType }, undefined, `the resource ${url}`);
  }

  /** `POST /launches/{launchId}/checks`: a page becomes a step of the launch; nothing is compared before the close. */
  async addCheck(launchId: string, request: CheckRequest): Promise<Check> {
    return this.#json(await this.#call("POST", `/launches/${encodeURIComponent(launchId)}/checks`, { json: request }));
  }

  /** `POST /launches/{launchId}/close`: Delta-QA compares the launch in the background. */
  async closeLaunch(launchId: string): Promise<void> {
    await this.#call("POST", `/launches/${encodeURIComponent(launchId)}/close`);
  }

  /** `GET /launches/{launchId}`: the result of the launch, as Delta-QA decides it. */
  async readLaunch(launchId: string, signal?: AbortSignal): Promise<LaunchResult> {
    return this.#json(await this.#call("GET", `/launches/${encodeURIComponent(launchId)}`, undefined, signal));
  }

  async #call(method: string, path: string, body?: Body, signal?: AbortSignal, subject?: string): Promise<Call> {
    const url = `${this.serverUrl}${API_PATH}${path}`;
    const headers: Record<string, string> = { Accept: "application/json", Authorization: `Bearer ${this.#apiKey}` };
    let sent: string | Uint8Array<ArrayBuffer> | undefined;
    if (body !== undefined && "json" in body) {
      headers["Content-Type"] = "application/json";
      sent = JSON.stringify(body.json);
    } else if (body !== undefined) {
      headers["Content-Type"] = body.contentType;
      sent = new Uint8Array(body.bytes); // a copy over an ArrayBuffer, as fetch takes it
    }
    let response: Response;
    let text: string;
    // A request never waits forever: a server or a network that stops answering is unreachable.
    const bounded = AbortSignal.timeout(CALL_TIMEOUT_MS);
    try {
      response = await fetch(url, { method, headers, body: sent, signal: signal === undefined ? bounded : AbortSignal.any([signal, bounded]) });
      text = await response.text();
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      throw new DeltaQaUnreachableError(this.#shown(`Delta-QA unreachable: ${method} ${url} — ${describe(error)}`), { cause: error });
    }
    const call = { method, path: new URL(url).pathname, status: response.status, text, subject };
    if (!response.ok) {
      throw this.#refusal(call);
    }
    return call;
  }

  #json<T>(call: Call): T {
    try {
      return JSON.parse(call.text) as T;
    } catch {
      // The SyntaxError quotes the body, which a server or a proxy may make echo the key: the message
      // shows the body, the key taken out, in its place.
      throw new DeltaQaApiError(
        this.#shown(`Delta-QA answered ${call.method} ${call.path} with HTTP ${call.status} and a body that is not JSON — ${call.text}`),
        call.status,
      );
    }
  }

  #refusal(call: Call): DeltaQaApiError {
    const about = call.subject === undefined ? "" : ` (${call.subject})`;
    const prefix = `Delta-QA refused ${call.method} ${call.path}${about}: HTTP ${call.status}`;
    const body = errorBodyOf(call.text);
    if (!body) {
      return new DeltaQaApiError(this.#shown(`${prefix} — ${call.text}`), call.status);
    }
    const params = JSON.parse(this.#shown(JSON.stringify(body.params ?? {}))) as Record<string, unknown>;
    const details = Object.keys(params).length > 0 ? ` ${JSON.stringify(params)}` : "";
    const meaning = body.message ? ` — ${body.message}` : "";
    const ticket = body.ticket ? ` (ticket ${body.ticket})` : "";
    return new DeltaQaApiError(
      this.#shown(`${prefix} ${body.code}${meaning}${details}${ticket}`),
      call.status,
      body.code,
      body.ticket,
      params,
    );
  }

  /** A text the SDK shows, the key taken out — a server or a proxy may echo it. */
  #shown(text: string): string {
    return text.split(this.#apiKey).join(KEY_SHOWN_AS);
  }
}

/** The body of a request: JSON, or the raw bytes of a resource and their type. */
type Body = { readonly json: unknown } | { readonly bytes: Uint8Array; readonly contentType: string };

/** An answer read whole. */
interface Call {
  method: string;
  path: string;
  status: number;
  text: string;
  /** What the request is about, named by a refusal: the resource of a `PUT`. */
  subject?: string | undefined;
}

/** The error of the API a body holds, or nothing when it holds something else (a proxy's page). */
function errorBodyOf(text: string): ErrorBody | undefined {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return undefined; // not JSON: the refusal shows the text as it came
  }
  return typeof body === "object" && body !== null && typeof (body as ErrorBody).code === "string" ? (body as ErrorBody) : undefined;
}

/** What a failed `fetch` says: its message, and the cause the network gave (`ECONNREFUSED`…). */
function describe(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const cause = error.cause instanceof Error ? `: ${error.cause.message}` : "";
  return `${error.message}${cause}`;
}
