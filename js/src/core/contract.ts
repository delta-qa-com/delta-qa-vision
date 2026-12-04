/**
 * The objects of the Vision API v1, as the contract `contract/openapi/v1.yaml` says them — and
 * only the ones the SDK speaks; `test/contract.http.test.ts` holds each type to its schema.
 *
 * The contract only grows: a value of an enumeration the SDK does not know may come back, and the
 * types of the answers tolerate it where the SDK reads them.
 */

export const BROWSERS = ["CHROMIUM"] as const;
export type Browser = (typeof BROWSERS)[number];

/** The browser the pages of a launch are reopened and compared in; absent from a launch: CHROMIUM. */
export const COMPARISON_BROWSERS = ["CHROMIUM", "FIREFOX", "WEBKIT"] as const;
export type ComparisonBrowser = (typeof COMPARISON_BROWSERS)[number];

/** The theme the page is told the person prefers (`prefers-color-scheme`). */
export const COLOR_SCHEMES = ["LIGHT", "DARK"] as const;
export type ColorScheme = (typeof COLOR_SCHEMES)[number];

/** Where the reference was found — the branch, the base branch, or without a branch. */
export const REFERENCE_FROM = ["BRANCH", "BASE_BRANCH", "UNBRANCHED"] as const;
export type ReferenceFrom = (typeof REFERENCE_FROM)[number];

/**
 * What Delta-QA decided about a launch: RUNNING while it compares, then NEW (no reference, never a
 * failure), PASSED, UNRESOLVED (a difference not judged), REJECTED (a difference judged a bug) or
 * FAILED (a technical failure).
 */
export const RESULTS = ["RUNNING", "NEW", "PASSED", "UNRESOLVED", "REJECTED", "FAILED"] as const;
export type Result = (typeof RESULTS)[number];

export const ERROR_CODES = [
  "AUTH_REQUIRED",
  "TOKEN_EXPIRED",
  "INVALID_TOKEN",
  "API_KEY_INVALID",
  "API_KEY_REQUIRED",
  "ORIGIN_FORBIDDEN",
  "WORKSPACE_FORBIDDEN",
  "INSUFFICIENT_ROLE",
  "WORKSPACE_NOT_FOUND",
  "NOT_FOUND",
  "METHOD_NOT_ALLOWED",
  "UNSUPPORTED_MEDIA_TYPE",
  "VALIDATION_ERROR",
  "SERVER_STARTING",
  "INTERNAL_ERROR",
  "RESOURCE_TOO_LARGE",
  "RESOURCE_HASH_MISMATCH",
  "LAUNCH_NOT_FOUND",
  "LAUNCH_CLOSED",
  "RESOURCE_MISSING",
  "COMMIT_NOT_FOUND",
  "LENGTH_REQUIRED",
  "COMMIT_REQUIRED",
  "BRANCH_REQUIRED",
  "PLAN_LIMIT_REACHED",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** A refusal, or a failure of Delta-QA, as the API answers it. */
export interface ErrorBody {
  /** One of {@link ERROR_CODES}, or a code added to the contract since. */
  readonly code: string;
  /** What the code means, in a sentence. */
  readonly message: string;
  /** What the refusal names — a field, an identifier, a state. */
  readonly params: Readonly<Record<string, unknown>>;
  /** This occurrence, to quote to the support. */
  readonly ticket: string;
}

/** The environment of the pages, given entire. */
export interface Environment {
  readonly browser: Browser;
  /** The width of the viewport, in CSS points. */
  readonly width: number;
  /** The height of the viewport, in CSS points. */
  readonly height: number;
  /** The BCP 47 language of the test's browser (`navigator.language`). */
  readonly language: string;
  /** The IANA time zone of the test's browser. */
  readonly timezone: string;
  readonly colorScheme: ColorScheme;
}

/** What opens a launch: a Vision test, in an environment, under a commit and a branch. */
export interface OpenLaunchRequest {
  /** The application of the test; with `testKey`, what recognises it. */
  readonly appName?: string;
  /** What recognises the test in the workspace. */
  readonly testKey: string;
  /** The name a test created by this launch takes. */
  readonly testName: string;
  readonly environment: Environment;
  /** The browser its pages are compared in; absent: CHROMIUM. The pages are captured by the program. */
  readonly browser?: ComparisonBrowser;
  /** The git commit tested, its hash as the CI gives it — required, never empty (COMMIT_REQUIRED). */
  readonly commit: string;
  /** The git tag of the commit tested, if it has one. */
  readonly tag?: string;
  /** The branch the launch is filed under, as the CI gives it — required, never empty (BRANCH_REQUIRED). */
  readonly branch: string;
  /** The branch it falls back on when its own has no reference. */
  readonly baseBranch?: string;
}

/** The reference a launch is compared to. */
export interface ComparedTo {
  readonly from: ReferenceFrom;
  /** The branch it is the reference of — absent for the reference without a branch. */
  readonly branch?: string;
}

/** A launch, as `POST /launches` answers it. */
export interface Launch {
  readonly launchId: string;
  /** Absent for a launch whose result is `NEW`. */
  readonly comparedTo?: ComparedTo;
  /** No reference to compare to: the result `NEW`. */
  readonly isNew: boolean;
}

/** The result of a launch, as `GET /launches/{launchId}` answers it. */
export interface LaunchResult {
  readonly launchId: string;
  readonly result: Result;
  /** No reference to compare to: the result `NEW`, never a failure — a person poses its reference in Delta-QA. */
  readonly isNew: boolean;
  /** The comparison of the launch in Delta-QA, where a person judges its differences. */
  readonly comparisonUrl: string;
}

/** The most bytes a resource holds (`PUT /resources/{sha256}`, `maxLength`): 30 MiB. */
export const MAX_RESOURCE_BYTES = 31_457_280;

/** The most hashes a declaration holds, and the most resources a check cites (`maxItems`). */
export const MAX_RESOURCES = 10_000;

/** What `POST /resources/missing` declares: the hashes of the resources the pages will cite. */
export interface DeclareResourcesRequest {
  /** Each a SHA-256, lowercase hexadecimal. */
  readonly sha256: readonly string[];
}

/** What `POST /resources/missing` answers: the hashes the workspace lacks, in the order declared. */
export interface MissingResources {
  readonly sha256: readonly string[];
}

/** A resource a check cites — the request the page made, and its response. */
export interface CitedResource {
  /** The address requested. */
  readonly url: string;
  /** The method of the request (GET, POST…). */
  readonly method: string;
  /** The SHA-256 of the body of the request, lowercase hexadecimal; empty without a body. */
  readonly requestBodyHash: string;
  /** The HTTP status of the response. */
  readonly status: number;
  /**
   * The type of the response; omitted when neither the site nor the browser gave one — Delta-QA takes
   * the one the extension of the address gives.
   */
  readonly contentType?: string;
  /** The SHA-256 of the bytes of the response, lowercase hexadecimal — sent before. */
  readonly sha256: string;
}

/** A page sent to a launch: a check, a step of the test. */
export interface CheckRequest {
  /** The name of the check: what pairs it with its reference. */
  readonly name?: string;
  /** The address of the page. */
  readonly url: string;
  /** The title of the page. */
  readonly title?: string;
  /** The HTML of the page, as the page script serialized it. */
  readonly html: string;
  /** The style rules the engine applies outside the HTML; empty without any. */
  readonly engineStyles: string;
  /** The resources the page cites. */
  readonly resources: readonly CitedResource[];
  /** The zones to ignore and to check; absent, the whole page is compared. */
  readonly zones?: Zones;
}

/** How a candidate of a selector set designates its element. */
export const SELECTOR_KINDS = ["CSS", "TEXT", "TEXT_CONTAINS", "ROLE", "LABEL", "HIERARCHICAL"] as const;
export type SelectorKind = (typeof SELECTOR_KINDS)[number];

/** The information of the page a candidate is drawn from. */
export const SELECTOR_SOURCES = ["TEST_ATTRIBUTE", "IDENTIFIER", "ACCESSIBLE_NAME", "NAME_ATTRIBUTE", "CLASS", "TEXT", "STRUCTURE"] as const;
export type SelectorSource = (typeof SELECTOR_SOURCES)[number];

/** The most zones a list of a check holds (`maxItems`). */
export const MAX_ZONES = 100;

/** The zones of a check: what Delta-QA leaves out of the comparison, or compares alone. */
export interface Zones {
  /** The zones left out of the comparison, whatever is checked. */
  readonly ignore?: readonly Zone[];
  /** The only zones compared; absent, the whole page is. */
  readonly check?: readonly Zone[];
}

/** One element of the page. */
export interface Zone {
  readonly selectorSet: SelectorSet;
}

/** The selector set of an element, as the capture script builds it in the page. */
export interface SelectorSet {
  readonly selectors: readonly Selector[];
  readonly properties: TargetProperties;
  readonly textTruncated: boolean;
}

/** A candidate of a selector set. */
export interface Selector {
  readonly kind: SelectorKind;
  readonly value: string;
  readonly ambiguous: boolean;
  readonly source: SelectorSource;
}

/** What recognises an element once no candidate resolves; a text it does not have is empty. */
export interface TargetProperties {
  readonly tagName: string;
  readonly visibleText: string;
  readonly accessibleName: string;
  readonly name: string;
  readonly id: string;
  readonly type: string;
  readonly ariaLabel: string;
  readonly alt: string;
  readonly href: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly neighborTexts: string;
  readonly absoluteXPath: string;
  readonly idRelativeXPath: string;
  readonly bounds: Bounds;
}

/** The box of an element in the coordinates of the document, in CSS points. */
export interface Bounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A check added, as `POST /launches/{launchId}/checks` answers it. */
export interface Check {
  /** The rank of the check in its launch, from 1. */
  readonly step: number;
}
