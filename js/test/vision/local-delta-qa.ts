import { readFileSync } from "node:fs";
import { parse } from "yaml";
import type { CommitCheck, CommitDetail, Result, SendCheckRequest } from "../../src/core/contract.js";
import { sha256Hex } from "../../src/core/resources.js";
import { startGate, type Answer, type LocalGate, type Received } from "../gate-server.js";

/** The address of the application a local Delta-QA links to. */
export const APP_URL = "https://app.delta-qa.example";

/** What the local Delta-QA decides about a check — RUNNING while it compares. */
export interface Decision {
  result: Result;
  isNew: boolean;
}

/** A check the local Delta-QA received: what it sent, and the identifier it was given. */
export interface LocalCheck {
  checkId: string;
  request: SendCheckRequest;
}

/** A local Delta-QA: the gate, and what it holds. */
export interface LocalDeltaQa {
  gate: LocalGate;
  /** The checks received, in order — a check sent again to its box included. */
  checks: LocalCheck[];
  /** The resources received, by hash. */
  stored: Map<string, Buffer>;
  /** The hashes received by `PUT /resources/{sha256}`, in order — one per sending. */
  sent: string[];
  /** How many times each commit was read (`GET /commits/{commit}`). */
  reads: Map<string, number>;
  close(): Promise<void>;
}

/** The statuses of a commit, the first that one of its checks holds winning; NEW only when all are NEW. */
const STATUS_ORDER = ["RUNNING", "FAILED", "REJECTED", "UNRESOLVED"] as const;

/**
 * Starts a gate that plays Delta-QA as a Vision test meets it: it answers the hashes it lacks, stores
 * the resources (their hash recomputed), receives each check alone (`POST /checks`) — refusing one
 * without a name, a commit or a branch, citing a hash it does not hold, or with a zone whose selector set
 * Delta-QA would refuse ({@link refusedZoneOf}) — and reads a commit (`GET /commits/{commit}`): the last
 * check of each box, each decided by `decide` given how many times the commit was read, its status
 * calculated as the contract says; COMMIT_NOT_FOUND without any. `comparisonUrl` is
 * `<app>/comparisons/<checkId>`.
 */
export async function startDeltaQa(decide: (request: SendCheckRequest, reads: number) => Decision): Promise<LocalDeltaQa> {
  const checks: LocalCheck[] = [];
  const stored = new Map<string, Buffer>();
  const sent: string[] = [];
  const reads = new Map<string, number>();
  const refusal = (status: number, code: string, params: Record<string, unknown> = {}): Answer => ({
    status,
    body: { code, message: "", params, ticket: "t-1" },
  });
  const gate = await startGate((request: Received): Answer => {
    const path = request.path.replace("/api/vision/v1", "");
    if (request.method === "POST" && path === "/resources/missing") {
      return { status: 200, body: { sha256: (request.body as { sha256: string[] }).sha256.filter((hash) => !stored.has(hash)) } };
    }
    if (request.method === "PUT" && path.startsWith("/resources/")) {
      const hash = path.slice("/resources/".length);
      if (sha256Hex(request.bytes) !== hash) {
        return refusal(400, "RESOURCE_HASH_MISMATCH");
      }
      stored.set(hash, request.bytes);
      sent.push(hash);
      return { status: 201 };
    }
    if (request.method === "POST" && path === "/checks") {
      const check = request.body as SendCheckRequest;
      if (!check.commit) {
        return refusal(400, "COMMIT_REQUIRED");
      }
      if (!check.branch) {
        return refusal(400, "BRANCH_REQUIRED");
      }
      if (!check.name) {
        return refusal(400, "VALIDATION_ERROR", { field: "name" });
      }
      const refusedZone = refusedZoneOf(check);
      if (refusedZone !== undefined) {
        return refusal(400, "VALIDATION_ERROR", { field: refusedZone });
      }
      const unknown = check.resources.filter((resource) => !stored.has(resource.sha256));
      if (unknown.length > 0) {
        return refusal(400, "RESOURCE_MISSING", { resources: unknown.map((resource) => resource.url) });
      }
      const checkId = `chk-${checks.length + 1}`;
      checks.push({ checkId, request: check });
      return { status: 201, body: { checkId, isNew: decide(check, 0).isNew, comparisonUrl: `${APP_URL}/comparisons/${checkId}` } };
    }
    if (request.method === "GET" && path.startsWith("/commits/")) {
      const commit = decodeURIComponent(path.slice("/commits/".length));
      const read = (reads.get(commit) ?? 0) + 1;
      reads.set(commit, read);
      const detail = commitOf(commit, checks, (check) => decide(check, read));
      return detail === undefined ? refusal(404, "COMMIT_NOT_FOUND", { commit }) : { status: 200, body: detail };
    }
    throw new Error(`Unexpected request: ${request.method} ${request.path}`);
  });
  return { gate, checks, stored, sent, reads, close: () => gate.close() };
}

/** The commit as `GET /commits/{commit}` answers it: the last check of each box; undefined without any. */
function commitOf(commit: string, checks: readonly LocalCheck[], decide: (request: SendCheckRequest) => Decision): CommitDetail | undefined {
  const last = new Map<string, LocalCheck>();
  for (const check of checks.filter((one) => one.request.commit === commit)) {
    const { appName, testKey, environment, browser, name } = check.request;
    const box = JSON.stringify([appName, testKey, environment, browser ?? "CHROMIUM", name]);
    last.delete(box);
    last.set(box, check);
  }
  if (last.size === 0) {
    return undefined;
  }
  const counted: CommitCheck[] = [...last.values()].map(({ checkId, request }) => ({
    checkId,
    name: request.name,
    ...(request.appName === undefined ? {} : { appName: request.appName }),
    testKey: request.testKey,
    testName: request.testName,
    environment: request.environment,
    browser: request.browser ?? "CHROMIUM",
    branch: request.branch,
    ...(request.baseBranch === undefined ? {} : { baseBranch: request.baseBranch }),
    ...decide(request),
    comparisonUrl: `${APP_URL}/comparisons/${checkId}`,
  }));
  const results = counted.map((check) => check.result);
  const status = STATUS_ORDER.find((one) => results.includes(one)) ?? (results.every((one) => one === "NEW") ? "NEW" : "PASSED");
  const tags = [...new Set(checks.flatMap((check) => (check.request.commit === commit && check.request.tag ? [check.request.tag] : [])))];
  return { commit, tags, firstScanAt: "2026-01-01T00:00:00Z", status, checks: counted, notRendered: [] };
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
export function refusedZoneOf(check: SendCheckRequest): string | undefined {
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
