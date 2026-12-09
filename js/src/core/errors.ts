/**
 * The environment does not let the SDK reach Delta-QA: a variable is missing or wrong.
 *
 * `variable` names the variable to set; the message says how, never its value.
 */
export class DeltaQaConfigurationError extends Error {
  override readonly name = "DeltaQaConfigurationError";

  constructor(
    message: string,
    readonly variable: string,
  ) {
    super(message);
  }
}

/**
 * A refusal answered by Delta-QA, or an answer the SDK cannot read.
 *
 * `code` names the cause (e.g. `API_KEY_INVALID`); `ticket` names this occurrence — the ticket to
 * quote to the support. Both are absent when the answer was not an error of the API (a
 * proxy's page): the message then shows the answer as it came. Never the API key: the SDK takes it out
 * of every text it shows.
 */
export class DeltaQaApiError extends Error {
  override readonly name = "DeltaQaApiError";

  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly ticket?: string,
    readonly params: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
  }
}

/** Delta-QA could not be reached: no answer came, the network said why (`cause`). */
export class DeltaQaUnreachableError extends Error {
  override readonly name = "DeltaQaUnreachableError";
}

/**
 * The wait for the result of a commit ran out: Delta-QA still compares one of its checks, or did not
 * answer the last reading within the wait. The checks keep being compared on Delta-QA.
 */
export class CommitWaitTimeoutError extends Error {
  override readonly name = "CommitWaitTimeoutError";

  /**
   * @param commit the commit waited for
   * @param timeoutMs the bound of the wait
   * @param lastStatus the status as last read — absent when no reading was answered
   */
  constructor(
    readonly commit: string,
    readonly timeoutMs: number,
    readonly lastStatus: string | undefined,
    options?: ErrorOptions,
  ) {
    super(
      lastStatus === undefined
        ? `Commit ${commit}: Delta-QA did not answer the reading of its result within the ${timeoutMs / 1000} s of the wait (--timeout)`
        : `Commit ${commit} is still ${lastStatus} after the ${timeoutMs / 1000} s of the wait (--timeout): Delta-QA keeps comparing its checks`,
      options,
    );
  }
}

/**
 * The page navigated while the check took it — its document replaced, by a reload of its own or a
 * redirection —, and again once its new document was taken: `url` names the page. Nothing is sent.
 */
export class PageNavigatedError extends Error {
  override readonly name = "PageNavigatedError";

  constructor(
    readonly url: string,
    options?: ErrorOptions,
  ) {
    super(
      `The page ${url} navigated while the check took it, and again once its new document was taken: ` +
        "nothing is sent — wait for the page the test checks (an element of it, its address) before the check",
      options,
    );
  }
}

/**
 * A resource the page cites could not be read, though an answer came — its body broke off, or the
 * request failed for another reason than the network. `url` names it; the check is not sent. A
 * resource no answer came for is not this error: the check leaves without it (`unreachableResources`).
 */
export class ResourceUnreadableError extends Error {
  override readonly name = "ResourceUnreadableError";

  constructor(
    readonly url: string,
    reason: string,
    options?: ErrorOptions,
  ) {
    super(`The resource ${url} the page cites could not be read: ${reason}`, options);
  }
}

/**
 * A resource the page cites is larger than Delta-QA admits; `url` names it, the check is not sent.
 * `bytes` is its size, or the bytes read when the reading stopped past the limit.
 */
export class ResourceTooLargeError extends Error {
  override readonly name = "ResourceTooLargeError";

  constructor(
    readonly url: string,
    readonly bytes: number,
    readonly maxBytes: number,
  ) {
    super(`The resource ${url} the page cites holds ${bytes} bytes, more than the ${maxBytes} Delta-QA admits (RESOURCE_TOO_LARGE)`);
  }
}

/**
 * A zone of a check designates no element of the page as the check takes it — at one of its sizes:
 * `zone` names its locator, `kind` whether it was to ignore or to check. Nothing is sent.
 */
export class ZoneNotFoundError extends Error {
  override readonly name = "ZoneNotFoundError";

  constructor(
    readonly kind: "ignore" | "check",
    readonly zone: string,
    size?: { readonly width: number; readonly height: number },
  ) {
    super(
      `The zone to ${kind} ${zone} designates no element of the page` +
        (size === undefined ? "" : ` at ${size.width}×${size.height}`) +
        ": the check is not sent — wait for the element, or remove the zone",
    );
  }
}

/**
 * The browser of the test has a screen density other than 1, the only one Delta-QA takes pages at:
 * a `srcset` would choose another variant at density 1 than the one the test saw. `devicePixelRatio` is the
 * density read; nothing is sent.
 */
export class UnsupportedDensityError extends Error {
  override readonly name = "UnsupportedDensityError";

  constructor(readonly devicePixelRatio: number) {
    super(
      `The browser of the test has a screen density of ${devicePixelRatio} (window.devicePixelRatio): Delta-QA takes pages ` +
        "at density 1 only — give the context deviceScaleFactor: 1 (use: { deviceScaleFactor: 1 } in playwright.config); nothing is sent",
    );
  }
}

/**
 * The browser of the test is not of Chromium's family: Delta-QA takes the page in Chrome, Chromium or
 * Edge only. Nothing is sent.
 */
export class UnsupportedBrowserError extends Error {
  override readonly name = "UnsupportedBrowserError";
  readonly code = "DELTAQA_UNSUPPORTED_BROWSER";

  /** @param browser the browser of the test, as its framework names it (`"firefox 135.0"`) */
  constructor(readonly browser: string) {
    super(
      `Delta-QA Vision captures the page in Chrome, Chromium or Edge. This test runs in ${browser}: run it under Chrome.`,
    );
  }
}

/**
 * A document of the page was still being received at the navigation timeout of the test: the browser
 * gives its copy of a file once every document of the page is received. Thrown by an adapter, named
 * by the core with the resource it waited for.
 */
export class DocumentStillReceivingError extends Error {
  override readonly name = "DocumentStillReceivingError";

  /** @param documentUrl the address of the document still being received */
  constructor(
    readonly documentUrl: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}
