import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  BROWSERS,
  COLOR_SCHEMES,
  COMMIT_STATUSES,
  COMPARISON_BROWSERS,
  ERROR_CODES,
  MAX_RESOURCE_BYTES,
  MAX_RESOURCES,
  MAX_ZONES,
  REFERENCE_FROM,
  RESULTS,
  SELECTOR_KINDS,
  SELECTOR_SOURCES,
  type Bounds,
  type CitedResource,
  type CommitCheck,
  type CommitDetail,
  type ComparedTo,
  type DeclareResourcesRequest,
  type Environment,
  type ErrorBody,
  type MissingResources,
  type NotRendered,
  type SendCheckRequest,
  type SentCheck,
  type Selector,
  type SelectorSet,
  type TargetProperties,
  type Zone,
  type Zones,
} from "../src/core/contract.js";
import { waitForCommit } from "../src/core/commit.js";
import { VisionGate } from "../src/core/gate.js";
import { sha256Hex } from "../src/core/resources.js";
import { startGate, type LocalGate } from "./gate-server.js";

/**
 * The SDK says what the Vision API v1 says: contract/openapi/v1.yaml, in the same
 * repository. The keys of each type are listed below, and TypeScript holds each list to its type
 * (`npm test` type-checks the tests): a field added to a type and not here, or to the contract and
 * not to the type, fails.
 */
interface Operation {
  responses: Record<string, unknown>;
}
const CONTRACT = parse(
  readFileSync(new URL("../../contract/openapi/v1.yaml", import.meta.url), "utf8"),
) as {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, { enum?: string[]; properties?: Record<string, unknown> }> };
};

/** The keys of a type, every one of them and no other — checked by the compiler. */
function keysOf<T>(keys: { [K in keyof Required<T>]: 1 }): string[] {
  return Object.keys(keys).sort();
}

const TYPES: Record<string, string[]> = {
  Error: keysOf<ErrorBody>({ code: 1, message: 1, params: 1, ticket: 1 }),
  Environment: keysOf<Environment>({ browser: 1, width: 1, height: 1, language: 1, timezone: 1, colorScheme: 1 }),
  SendCheckRequest: keysOf<SendCheckRequest>({
    appName: 1, testKey: 1, testName: 1, environment: 1, browser: 1, commit: 1, tag: 1, branch: 1, baseBranch: 1,
    name: 1, url: 1, title: 1, html: 1, engineStyles: 1, resources: 1, zones: 1,
  }),
  ComparedTo: keysOf<ComparedTo>({ from: 1, branch: 1 }),
  SentCheck: keysOf<SentCheck>({ checkId: 1, comparedTo: 1, isNew: 1, comparisonUrl: 1 }),
  CommitDetail: keysOf<CommitDetail>({ commit: 1, tags: 1, firstScanAt: 1, status: 1, checks: 1, notRendered: 1 }),
  CommitCheck: keysOf<CommitCheck>({
    checkId: 1, name: 1, appName: 1, testKey: 1, testName: 1, environment: 1, browser: 1, branch: 1, baseBranch: 1, result: 1, isNew: 1,
    comparisonUrl: 1,
  }),
  NotRendered: keysOf<NotRendered>({ testKey: 1, testName: 1, environment: 1, browser: 1, name: 1 }),
  Zones: keysOf<Zones>({ ignore: 1, check: 1 }),
  Zone: keysOf<Zone>({ selectorSet: 1 }),
  SelectorSet: keysOf<SelectorSet>({ selectors: 1, properties: 1, textTruncated: 1 }),
  Selector: keysOf<Selector>({ kind: 1, value: 1, ambiguous: 1, source: 1 }),
  TargetProperties: keysOf<TargetProperties>({
    tagName: 1, visibleText: 1, accessibleName: 1, name: 1, id: 1, type: 1, ariaLabel: 1, alt: 1, href: 1, attributes: 1,
    neighborTexts: 1, absoluteXPath: 1, idRelativeXPath: 1, bounds: 1,
  }),
  Bounds: keysOf<Bounds>({ x: 1, y: 1, width: 1, height: 1 }),
  CitedResource: keysOf<CitedResource>({ url: 1, method: 1, requestBodyHash: 1, status: 1, contentType: 1, sha256: 1 }),
  DeclareResourcesRequest: keysOf<DeclareResourcesRequest>({ sha256: 1 }),
  MissingResources: keysOf<MissingResources>({ sha256: 1 }),
};

/** The keys a type requires — those without `?` —, checked by the compiler. */
type RequiredKeys<T> = { [K in keyof T]-?: object extends Pick<T, K> ? never : K }[keyof T];
function requiredOf<T>(keys: { [K in RequiredKeys<T>]: 1 }): string[] {
  return Object.keys(keys).sort();
}

/**
 * The required keys of each request the SDK sends, and of each answer it reads: a field the contract
 * requires is never left out, nor read as optional.
 */
const REQUIRED: Record<string, string[]> = {
  SendCheckRequest: requiredOf<SendCheckRequest>({
    testKey: 1, testName: 1, environment: 1, commit: 1, branch: 1, name: 1, url: 1, html: 1, engineStyles: 1, resources: 1,
  }),
  DeclareResourcesRequest: requiredOf<DeclareResourcesRequest>({ sha256: 1 }),
  SentCheck: requiredOf<SentCheck>({ checkId: 1, isNew: 1, comparisonUrl: 1 }),
  CommitDetail: requiredOf<CommitDetail>({ commit: 1, tags: 1, firstScanAt: 1, status: 1, checks: 1, notRendered: 1 }),
  CommitCheck: requiredOf<CommitCheck>({
    checkId: 1, testKey: 1, testName: 1, environment: 1, browser: 1, result: 1, isNew: 1, comparisonUrl: 1,
  }),
  NotRendered: requiredOf<NotRendered>({ testKey: 1, testName: 1, environment: 1, browser: 1, name: 1 }),
};

/** The schemas of the contract the SDK does not speak, and why. */
const NOT_SPOKEN: Record<string, string> = {
  Commit: "the SDK reads one commit (wait), never the list of the commits",
  CommitPage: "the SDK reads one commit (wait), never the list of the commits",
};

/** The routes of the contract the SDK does not call, and why. */
const ROUTES_NOT_CALLED: Record<string, string> = {
  "GET /commits": "the SDK reads one commit (wait), never the list of the commits",
};

let gate: LocalGate | undefined;

afterEach(async () => {
  await gate?.close();
  gate = undefined;
});

describe("the SDK and openapi/v1.yaml", () => {
  it("each type has the properties of its schema; each schema of an object is a type's, or one the SDK does not speak", () => {
    const objects = Object.entries(CONTRACT.components.schemas)
      .filter(([, schema]) => schema.properties !== undefined)
      .map(([name]) => name);

    expect([...Object.keys(TYPES), ...Object.keys(NOT_SPOKEN).filter((name) => objects.includes(name))].sort()).toEqual(objects.sort());
    for (const [name, keys] of Object.entries(TYPES)) {
      expect(keys, name).toEqual(Object.keys(CONTRACT.components.schemas[name]?.properties ?? {}).sort());
    }
  });

  it("each request the SDK sends and each answer it reads requires the fields its schema requires — the commit and the name of a check included", () => {
    const schemas = CONTRACT.components.schemas as Record<string, { required?: string[] }>;
    for (const [name, keys] of Object.entries(REQUIRED)) {
      expect(keys, name).toEqual([...(schemas[name]?.required ?? [])].sort());
    }
    expect(REQUIRED.SendCheckRequest).toEqual(expect.arrayContaining(["commit", "name"]));
  });

  it("each enumeration has the values of its schema, in the same order — the error codes included", () => {
    const enumOf = (name: string) => CONTRACT.components.schemas[name]?.enum;
    const typed: Record<string, readonly string[]> = {
      Browser: BROWSERS,
      ComparisonBrowser: COMPARISON_BROWSERS,
      ColorScheme: COLOR_SCHEMES,
      ReferenceFrom: REFERENCE_FROM,
      Result: RESULTS,
      CommitStatus: COMMIT_STATUSES,
      ErrorCode: ERROR_CODES,
      SelectorKind: SELECTOR_KINDS,
      SelectorSource: SELECTOR_SOURCES,
    };

    for (const [name, values] of Object.entries(typed)) {
      expect([...values], name).toEqual(enumOf(name));
    }
    const enums = Object.entries(CONTRACT.components.schemas)
      .filter(([, schema]) => schema.enum !== undefined)
      .map(([name]) => name);
    expect([...Object.keys(typed), ...Object.keys(NOT_SPOKEN).filter((name) => enums.includes(name))].sort()).toEqual(enums.sort());
  });

  it("the limits the SDK checks before sending are the contract's: 30 MiB a resource, 10 000 resources, 100 zones a list", () => {
    const schemas = CONTRACT.components.schemas as Record<string, { properties?: Record<string, { maxItems?: number }> }>;
    const put = CONTRACT.paths["/resources/{sha256}"]?.put as unknown as {
      requestBody: { content: Record<string, { schema: { maxLength: number } }> };
    };

    expect(put.requestBody.content["*/*"]?.schema.maxLength).toBe(MAX_RESOURCE_BYTES);
    expect(schemas.DeclareResourcesRequest?.properties?.sha256?.maxItems).toBe(MAX_RESOURCES);
    expect(schemas.SendCheckRequest?.properties?.resources?.maxItems).toBe(MAX_RESOURCES);
    expect(schemas.Zones?.properties?.ignore?.maxItems).toBe(MAX_ZONES);
    expect(schemas.Zones?.properties?.check?.maxItems).toBe(MAX_ZONES);
  });

  it("the SDK calls routes of the contract, answered with the contract's status — each route it does not call says why", async () => {
    const statusOf = (route: string) => {
      const [verb, path] = route.split(" ") as [string, string];
      return Object.keys(CONTRACT.paths[path]?.[verb.toLowerCase()]?.responses ?? {}).find((status) => status.startsWith("2"));
    };
    const template = (method: string, path: string) =>
      Object.entries(CONTRACT.paths)
        .flatMap(([pattern, operations]) => Object.keys(operations).map((verb) => ({ pattern, verb: verb.toUpperCase() })))
        .find(({ pattern, verb }) => verb === method && new RegExp(`^/api/vision/v1${pattern.replace(/\{[^}]+\}/g, "[^/]+")}$`).test(path));
    gate = await startGate((request) => {
      const found = template(request.method, request.path);
      if (!found) {
        throw new Error(`Not a route of the contract: ${request.method} ${request.path}`);
      }
      const status = Number(statusOf(`${found.verb} ${found.pattern}`));
      if (found.pattern === "/checks") {
        return { status, body: { checkId: "chk-1", isNew: true, comparisonUrl: "https://app.delta-qa.example/comparisons/chk-1" } };
      }
      if (found.pattern === "/resources/missing") {
        return { status, body: { sha256: (request.body as DeclareResourcesRequest).sha256 } };
      }
      if (found.pattern === "/commits/{commit}") {
        return { status, body: { commit: "a1b2c3d", tags: [], firstScanAt: "2026-01-01T00:00:00Z", status: "NEW", checks: [], notRendered: [] } };
      }
      return { status };
    });

    const vision = VisionGate.fromEnvironment({ DELTAQA_API_KEY: "dqa_test", DELTAQA_SERVER_URL: gate.url });
    const css = Buffer.from("body{}");
    const sha256 = sha256Hex(css);
    await vision.declareResources({ sha256: [sha256] });
    await vision.sendResource(sha256, "text/css", css, "https://shop.example/site.css");
    await vision.sendCheck({
      testKey: "checkout",
      testName: "Checkout",
      environment: { browser: "CHROMIUM", width: 800, height: 600, language: "en-US", timezone: "UTC", colorScheme: "DARK" },
      commit: "a1b2c3d",
      branch: "main",
      name: "Cart",
      url: "https://shop.example/cart",
      html: "<html></html>",
      engineStyles: "",
      resources: [],
    });
    await waitForCommit(vision, "a1b2c3d", { timeoutMs: 5_000, pollIntervalMs: 1 });

    const called = new Set(gate.received.map((request) => {
      const found = template(request.method, request.path);
      return `${found?.verb} ${found?.pattern}`;
    }));
    const all = Object.entries(CONTRACT.paths).flatMap(([path, operations]) => Object.keys(operations).map((verb) => `${verb.toUpperCase()} ${path}`));
    expect([...called, ...Object.keys(ROUTES_NOT_CALLED)].sort()).toEqual(all.sort());
  });
});
