import { readFileSync } from "node:fs";
import { parse } from "yaml";
import type { CheckRequest, OpenLaunchRequest, Result } from "../../src/core/contract.js";
import { sha256Hex } from "../../src/core/resources.js";
import { startGate, type Answer, type LocalGate, type Received } from "../gate-server.js";

/** The address of the application a local Delta-QA links to. */
export const APP_URL = "https://app.delta-qa.example";

/** What the local Delta-QA decides about a launch at its close — RUNNING while it has not yet. */
export interface Decision {
  result: Result;
  isNew: boolean;
}

/** A launch the local Delta-QA opened: what opened it, its checks, and whether it was closed. */
export interface LocalLaunch {
  launchId: string;
  request: OpenLaunchRequest;
  checks: CheckRequest[];
  closed: boolean;
  /** How many times its result was read once closed. */
  reads: number;
}

/** A local Delta-QA: the gate, and what it holds. */
export interface LocalDeltaQa {
  gate: LocalGate;
  launches: LocalLaunch[];
  /** The resources received, by hash. */
  stored: Map<string, Buffer>;
  /** The hashes received by `PUT /resources/{sha256}`, in order — one per sending. */
  sent: string[];
  /**
   * Closes every launch still open, as the server closes the launches left without a check for its
   * delay: their close is then refused (`LAUNCH_CLOSED`), their result read.
   */
  closeIdleLaunches(): void;
  close(): Promise<void>;
}

/**
 * Starts a gate that plays Delta-QA as a Vision test meets it: it opens launches, answers the hashes it
 * lacks, stores the resources (their hash recomputed), refuses a check citing a hash it does not hold or
 * a zone whose selector set Delta-QA would refuse ({@link refusedZoneOf}), refuses the close of a launch
 * already closed (`LAUNCH_CLOSED`), and decides each closed launch by `decide`; `comparisonUrl` is `<app>/comparisons/<launchId>`, as the
 * server composes it.
 */
export async function startDeltaQa(decide: (request: OpenLaunchRequest, launch: LocalLaunch) => Decision): Promise<LocalDeltaQa> {
  const launches: LocalLaunch[] = [];
  const stored = new Map<string, Buffer>();
  const sent: string[] = [];
  const launchOf = (path: string): LocalLaunch => {
    const launch = launches.find((one) => path === `/launches/${one.launchId}` || path.startsWith(`/launches/${one.launchId}/`));
    if (!launch) {
      throw new Error(`No launch at ${path}`);
    }
    return launch;
  };
  const gate = await startGate((request: Received): Answer => {
    const path = request.path.replace("/api/vision/v1", "");
    if (request.method === "POST" && path === "/launches") {
      const launch: LocalLaunch = { launchId: `cmp-${launches.length + 1}`, request: request.body as OpenLaunchRequest, checks: [], closed: false, reads: 0 };
      launches.push(launch);
      return { status: 201, body: { launchId: launch.launchId, isNew: decide(launch.request, launch).isNew } };
    }
    if (request.method === "POST" && path === "/resources/missing") {
      return { status: 200, body: { sha256: (request.body as { sha256: string[] }).sha256.filter((hash) => !stored.has(hash)) } };
    }
    if (request.method === "PUT" && path.startsWith("/resources/")) {
      const hash = path.slice("/resources/".length);
      if (sha256Hex(request.bytes) !== hash) {
        return { status: 400, body: { code: "RESOURCE_HASH_MISMATCH", message: "", params: {}, ticket: "t-1" } };
      }
      stored.set(hash, request.bytes);
      sent.push(hash);
      return { status: 201 };
    }
    if (request.method === "POST" && path.endsWith("/checks")) {
      const launch = launchOf(path);
      const check = request.body as CheckRequest;
      const refusedZone = refusedZoneOf(check);
      if (refusedZone !== undefined) {
        return { status: 400, body: { code: "VALIDATION_ERROR", message: "", params: { field: refusedZone }, ticket: "t-3" } };
      }
      const unknown = check.resources.filter((resource) => !stored.has(resource.sha256));
      if (unknown.length > 0 || launch.closed) {
        return { status: 400, body: { code: unknown.length > 0 ? "RESOURCE_MISSING" : "LAUNCH_CLOSED", message: "", params: {}, ticket: "t-2" } };
      }
      launch.checks.push(check);
      return { status: 201, body: { step: launch.checks.length } };
    }
    if (request.method === "POST" && path.endsWith("/close")) {
      const launch = launchOf(path);
      if (launch.closed) {
        return { status: 409, body: { code: "LAUNCH_CLOSED", message: "The launch is closed.", params: { launchId: launch.launchId }, ticket: "t-4" } };
      }
      launch.closed = true;
      return { status: 202 };
    }
    if (request.method === "GET" && path.startsWith("/launches/")) {
      const launch = launchOf(path);
      if (launch.closed) {
        launch.reads += 1;
      }
      const decision = launch.closed ? decide(launch.request, launch) : { result: "RUNNING" as const, isNew: false };
      return {
        status: 200,
        body: { launchId: launch.launchId, ...decision, comparisonUrl: `${APP_URL}/comparisons/${launch.launchId}` },
      };
    }
    throw new Error(`Unexpected request: ${request.method} ${request.path}`);
  });
  const closeIdleLaunches = () => {
    for (const launch of launches) {
      launch.closed = true;
    }
  };
  return { gate, launches, stored, sent, closeIdleLaunches, close: () => gate.close() };
}

/** The schemas of openapi/v1.yaml, as far as a zone reads them. */
const SCHEMAS = (
  parse(readFileSync(new URL("../../../contract/openapi/v1.yaml", import.meta.url), "utf8")) as {
    components: { schemas: Record<string, { required?: string[]; properties?: Record<string, unknown> }> };
  }
).components.schemas;

/** The field of `value` that breaks the schema `name` of the contract: a key it lacks, or one it does not hold. */
function offContract(name: string, value: unknown, field: string): string | undefined {
  const schema = SCHEMAS[name];
  if (schema?.properties === undefined) {
    throw new Error(`openapi/v1.yaml has no schema ${name}`);
  }
  if (typeof value !== "object" || value === null) {
    return field;
  }
  const keys = Object.keys(value);
  const unknown = keys.find((key) => !(key in (schema.properties ?? {})));
  const missing = (schema.required ?? []).find((key) => !keys.includes(key));
  return unknown !== undefined ? `${field}.${unknown}` : missing !== undefined ? `${field}.${missing}` : undefined;
}

/**
 * The field of the first zone of a check Delta-QA refuses, as the contract `contract/openapi/v1.yaml`
 * refuses it: a key its schemas do not hold or
 * require (`additionalProperties: false`), a selector set without candidates or without a CSS one —
 * undefined when every zone is accepted.
 */
export function refusedZoneOf(check: CheckRequest): string | undefined {
  for (const kind of ["ignore", "check"] as const) {
    for (const [rank, zone] of (check.zones?.[kind] ?? []).entries()) {
      const field = `zones.${kind}[${rank}]`;
      const set = zone.selectorSet;
      const refused =
        offContract("Zone", zone, field) ??
        offContract("SelectorSet", set, `${field}.selectorSet`) ??
        set.selectors.map((one, at) => offContract("Selector", one, `${field}.selectorSet.selectors[${at}]`)).find((one) => one !== undefined) ??
        offContract("TargetProperties", set.properties, `${field}.selectorSet.properties`) ??
        offContract("Bounds", set.properties.bounds, `${field}.selectorSet.properties.bounds`);
      if (refused !== undefined) {
        return refused;
      }
      if (set.selectors.length === 0 || !set.selectors.some((one) => one.kind === "CSS" || one.kind === "HIERARCHICAL")) {
        return `${field}.selectorSet`;
      }
    }
  }
  return undefined;
}
