/**
 * The objects of the Vision API v1, as the contract `contract/openapi/v1.yaml` says them — and
 * only the ones the SDK speaks; `test/contract.http.test.ts` holds each type to its schema.
 *
 * The contract only grows: a value of an enumeration the SDK does not know may come back, and the
 * types of the answers tolerate it where the SDK reads them.
 */

export const BROWSERS = ["CHROMIUM"] as const;
export type Browser = (typeof BROWSERS)[number];

/** The browser the page of a check is reopened and compared in; absent from a check: CHROMIUM. */
export const COMPARISON_BROWSERS = ["CHROMIUM", "FIREFOX", "WEBKIT"] as const;
export type ComparisonBrowser = (typeof COMPARISON_BROWSERS)[number];

/** The theme the page is told the person prefers (`prefers-color-scheme`). */
export const COLOR_SCHEMES = ["LIGHT", "DARK"] as const;
export type ColorScheme = (typeof COLOR_SCHEMES)[number];

/** Where the reference was found — the branch, the base branch, or without a branch. */
export const REFERENCE_FROM = ["BRANCH", "BASE_BRANCH", "UNBRANCHED"] as const;
export type ReferenceFrom = (typeof REFERENCE_FROM)[number];

/**
 * What Delta-QA decided about a check: RUNNING while it compares, then NEW (no reference, never a
 * failure), PASSED, UNRESOLVED (a difference not judged), REJECTED (a difference judged a bug) or
 * FAILED (a technical failure).
 */
export const RESULTS = ["RUNNING", "NEW", "PASSED", "UNRESOLVED", "REJECTED", "FAILED"] as const;
export type Result = (typeof RESULTS)[number];

/**
 * The status of a commit, calculated from the last check of each name of each test in each
 * environment, in this order: RUNNING if one is compared; FAILED; REJECTED; UNRESOLVED; PASSED, a check
 * NEW beside one compared included; NEW, every check NEW.
 */
export const COMMIT_STATUSES = ["RUNNING", "FAILED", "REJECTED", "UNRESOLVED", "PASSED", "NEW"] as const;
export type CommitStatus = (typeof COMMIT_STATUSES)[number];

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

/** The reference a check is compared to. */
export interface ComparedTo {
  readonly from: ReferenceFrom;
  /** The branch it is the reference of — absent for the reference without a branch. */
  readonly branch?: string;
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

/**
 * A check, as `POST /checks` sends it: its box — the test, its environment, its browser, its commit,
 * its branch and its name — and its page.
 */
export interface SendCheckRequest {
  /** The application of the test; with `testKey`, what recognises it. */
  readonly appName?: string;
  /** What recognises the test in the workspace. */
  readonly testKey: string;
  /** The name a test created by this check takes. */
  readonly testName: string;
  readonly environment: Environment;
  /** The browser its page is compared in; absent: CHROMIUM. The page is captured by the program. */
  readonly browser?: ComparisonBrowser;
  /** The git commit tested, its hash as the CI gives it — required, never empty (COMMIT_REQUIRED). */
  readonly commit: string;
  /** The git tag of the commit tested, if it has one. */
  readonly tag?: string;
  /** The branch the check is filed under, as the CI gives it — required, never empty (BRANCH_REQUIRED). */
  readonly branch: string;
  /** The branch it falls back on when its own has no reference. */
  readonly baseBranch?: string;
  /** The name of the check, what alone pairs it with its reference; the same name sent again replaces it. */
  readonly name: string;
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

/** A check received, as `POST /checks` answers it: its comparison runs in the background. */
export interface SentCheck {
  readonly checkId: string;
  /** The reference it is compared to — absent for a new check. */
  readonly comparedTo?: ComparedTo;
  /** No check of its name to compare to: a new check. */
  readonly isNew: boolean;
  /** The comparison of the check in Delta-QA. */
  readonly comparisonUrl: string;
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

/** A check that counts in a commit, as `GET /commits/{commit}` answers it. */
export interface CommitCheck {
  readonly checkId: string;
  /** The name of the check — absent for a check sent before checks had a name. */
  readonly name?: string;
  /** The application of the test — absent without one. */
  readonly appName?: string;
  readonly testKey: string;
  readonly testName: string;
  readonly environment: Environment;
  readonly browser: ComparisonBrowser;
  /** The branch the check is filed under — absent without one. */
  readonly branch?: string;
  /** The branch it falls back on — absent without one. */
  readonly baseBranch?: string;
  /** One of {@link RESULTS}, or a result added to the contract since. */
  readonly result: string;
  readonly isNew: boolean;
  readonly comparisonUrl: string;
}

/** A check the reference holds that the commit did not send: shown, never compared, never counted in the status. */
export interface NotRendered {
  readonly testKey: string;
  readonly testName: string;
  readonly environment: Environment;
  readonly browser: ComparisonBrowser;
  readonly name: string;
}

/** A commit and its checks, as `GET /commits/{commit}` answers it. */
export interface CommitDetail {
  readonly commit: string;
  /** The git tags of the checks that count in it, each once. */
  readonly tags: readonly string[];
  /** When its first check was received. */
  readonly firstScanAt: string;
  /** One of {@link COMMIT_STATUSES}, or a status added to the contract since. */
  readonly status: string;
  /** The checks that count in it, in the order they were received. */
  readonly checks: readonly CommitCheck[];
  /** The checks the reference holds that the commit did not send. */
  readonly notRendered: readonly NotRendered[];
}
