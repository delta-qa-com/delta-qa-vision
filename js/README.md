# @delta-qa/vision

Delta-QA's visual regression SDK for Playwright. A test sends its pages to Delta-QA, which compares each of them with the reference of the test in the same environment. Delta-QA is artificial sight: it compares the way a human eye would. A pixel-by-pixel comparison flags differences no one can see — false positives — and misses changes a person notices — false negatives. Delta-QA reports only the differences a person can see, and decides the result.

The package has one API, the **Vision API** — `open`, `check`, `close`, and only the settings Delta-QA applies:

| Import | API |
|---|---|
| `@delta-qa/vision` | The Vision API |
| `@delta-qa/vision/fixture` | The Playwright fixture of the Vision API: `test` gives `vision`, and closes each Vision test after the test |

## Requirements

- Node.js 22 or later — the Node.js LTS lines still maintained
- `@playwright/test` 1.63 or later, a peer dependency: the SDK is tested on the three last minor versions of Playwright

## Installation

```bash
npm install --save-dev @delta-qa/vision
```

## Environment variables

| Variable | Purpose |
|---|---|
| `DELTAQA_API_KEY` | An API key of your workspace (`dqa_…`) whose role can edit, to send pages. An administrator creates it in *Settings → Workspace → API keys*; it is shown once. The workspace is the key's: there is no workspace setting |
| `DELTAQA_SERVER_URL` | The root of your Delta-QA server, e.g. `http://localhost:9327`; the SaaS, `https://api.delta-qa.com`, when not set |

Without a key, opening a launch fails and says which variable to set. The key is sent in the `Authorization` header only: it never appears in an error message, a log or a link of the SDK.

## The Vision API

With the fixture, the Vision tests a test opens are closed after it:

```ts
import { test } from "@delta-qa/vision/fixture";

// The commit, the tag and the branches of the run, read in the variables of GitLab CI (see below for each CI)
const run = {
  commit: process.env.CI_COMMIT_SHA!,
  tag: process.env.CI_COMMIT_TAG || null,
  branch: (process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME || process.env.CI_COMMIT_BRANCH)!,
  baseBranch: process.env.CI_MERGE_REQUEST_TARGET_BRANCH_NAME || null,
};

test("checkout", async ({ page, vision }) => {
  const checkout = await vision.open(page, { id: "checkout", name: "Checkout", app: "Shop", ...run });
  await page.goto("https://shop.example/cart");
  await checkout.check("Cart");
  await page.getByRole("button", { name: "Pay" }).click();
  await checkout.check("Payment");
}); // closed by the fixture: fails the test when Delta-QA decides UNRESOLVED, REJECTED or FAILED — NEW passes
```

Without the fixture, close the Vision test in an `afterEach`:

```ts
import { test } from "@playwright/test";
import { open, type VisionTest } from "@delta-qa/vision";

let vision: VisionTest | undefined;

test.afterEach(async () => {
  await vision?.close(); // fails the test when Delta-QA decides UNRESOLVED, REJECTED or FAILED
  vision = undefined;
});

test("checkout", async ({ page }) => {
  vision = await open(page, { id: "checkout", name: "Checkout", app: "Shop", ...run }); // run: as above
  await page.goto("https://shop.example/cart");
  await vision.check("Cart");
});
```

Do not call `close()` in the body of the test: a step that fails before it leaves the Vision test open, and the wait for Delta-QA's verdict takes the time of the test. The fixture and `afterEach` close it in the time of the teardown, which Playwright Test gives its own timeout, equal to the test's.

`open(page, settings)` opens the test; only these settings exist — another one does not compile, nor one of the four required for the run left out:

| Setting | Meaning |
|---|---|
| `id` | What recognises the test, with `app`: keep it when the name changes; a new `id` is a new test |
| `name` | The name Delta-QA shows the test under |
| `app` | The application of the test, a label; optional |
| `commit` | **Required**, never `null`: the git commit tested, its hash as the CI gives it — every launch tests a commit. Machines in parallel share it by giving the same text |
| `tag` | **Required**: the git tag of the commit, shown beside it; `null` when the commit has none — the common case |
| `branch` | **Required**, never `null`: the branch of the launch, as the CI gives it — every launch is under a branch. The build of a tag or of a detached commit gives the branch it is built for |
| `baseBranch` | **Required**: the branch whose reference is used while `branch` has none — the target of a pull or merge request; `null` without one (a push). Equal to `branch`, it is not sent |
| `sizes` | The sizes the page is taken at, e.g. `[{ width: 1280, height: 720 }, { width: 375, height: 667 }]`: one launch per size, the page resized in the test's browser at each check, its resources sent once; without it, the page's own size |

The SDK guesses none of the four: read them in the variables of your CI. A tag or a base branch that does not exist is written `null`; the commit and the branch always exist. A value left out, `undefined` or empty is refused — at compile time, and with a `TypeError` naming it at run time, nothing sent. A test is never posed as a reference by the SDK: a test without a reference is `NEW`, it passes, and a person poses its reference in Delta-QA. The settings of each CI — on the build of a tag, no variable gives the branch: the `TypeError` names it, give the branch the tag is built for:

```ts
// GitHub Actions — on a pull request, GITHUB_SHA is the merge commit GitHub builds
const run = {
  commit: process.env.GITHUB_SHA!,
  tag: process.env.GITHUB_REF_TYPE === "tag" ? process.env.GITHUB_REF_NAME! : null,
  branch: (process.env.GITHUB_HEAD_REF || (process.env.GITHUB_REF_TYPE === "branch" ? process.env.GITHUB_REF_NAME : undefined))!,
  baseBranch: process.env.GITHUB_BASE_REF || null,
};
// GitLab CI
const run = {
  commit: process.env.CI_COMMIT_SHA!,
  tag: process.env.CI_COMMIT_TAG || null,
  branch: (process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME || process.env.CI_COMMIT_BRANCH)!,
  baseBranch: process.env.CI_MERGE_REQUEST_TARGET_BRANCH_NAME || null,
};
// Azure Pipelines
const run = {
  commit: process.env.BUILD_SOURCEVERSION!,
  tag: process.env.BUILD_SOURCEBRANCH?.match(/^refs\/tags\/(.+)$/)?.[1] ?? null,
  branch: (process.env.SYSTEM_PULLREQUEST_SOURCEBRANCH?.replace(/^refs\/heads\//, "") || process.env.BUILD_SOURCEBRANCH?.match(/^refs\/heads\/(.+)$/)?.[1])!,
  baseBranch: process.env.SYSTEM_PULLREQUEST_TARGETBRANCH?.replace(/^refs\/heads\//, "") || null,
};
// AWS CodeBuild
const run = {
  commit: process.env.CODEBUILD_RESOLVED_SOURCE_VERSION!,
  tag: process.env.CODEBUILD_WEBHOOK_TRIGGER?.match(/^tag\/(.+)$/)?.[1] ?? null,
  branch: process.env.CODEBUILD_WEBHOOK_HEAD_REF?.match(/^refs\/heads\/(.+)$/)?.[1]!,
  baseBranch: process.env.CODEBUILD_WEBHOOK_BASE_REF?.match(/^refs\/heads\/(.+)$/)?.[1] ?? null,
};
// Google Cloud Build — substitutions: pass them in the env of the test step (or automapSubstitutions: true)
const run = {
  commit: process.env.COMMIT_SHA!,
  tag: process.env.TAG_NAME || null,
  branch: (process.env.BRANCH_NAME || process.env._HEAD_BRANCH)!,
  baseBranch: process.env._BASE_BRANCH || null,
};
// Bitbucket Pipelines
const run = {
  commit: process.env.BITBUCKET_COMMIT!,
  tag: process.env.BITBUCKET_TAG || null,
  branch: process.env.BITBUCKET_BRANCH!,
  baseBranch: process.env.BITBUCKET_PR_DESTINATION_BRANCH || null,
};
// CircleCI — no variable gives the base branch
const run = {
  commit: process.env.CIRCLE_SHA1!,
  tag: process.env.CIRCLE_TAG || null,
  branch: process.env.CIRCLE_BRANCH!,
  baseBranch: null,
};
// Jenkins (multibranch pipeline, Git plugin)
const run = {
  commit: process.env.GIT_COMMIT!,
  tag: process.env.TAG_NAME || null,
  branch: (process.env.CHANGE_BRANCH || (process.env.TAG_NAME ? undefined : process.env.BRANCH_NAME))!,
  baseBranch: process.env.CHANGE_TARGET || null,
};
```

For Google Cloud Build, the step that runs the tests passes the substitutions:

```yaml
env: ["COMMIT_SHA=$COMMIT_SHA", "TAG_NAME=$TAG_NAME", "BRANCH_NAME=$BRANCH_NAME", "_HEAD_BRANCH=$_HEAD_BRANCH", "_BASE_BRANCH=$_BASE_BRANCH"]
```

The language, the time zone and the theme are read in the test's browser. Delta-QA takes pages at screen density 1 only: a test whose browser has another `devicePixelRatio` fails with `UnsupportedDensityError`, nothing sent — give its context `deviceScaleFactor: 1`.

`check(name)` sends the page as it is: its name is required and unique in the test. It waits for the sending only; Delta-QA compares after the close. Its resources are read from the page, and those Delta-QA already holds are not sent again.

`check(name, { ignore, region })` designates zones with Playwright locators — the only settings of a check:

```ts
await vision.check("Cart", { ignore: [page.locator("time"), page.getByTestId("advert")] });
await vision.check("Basket", { region: page.locator("#basket") });
```

| Setting | Meaning |
|---|---|
| `ignore` | The elements left out of the comparison, on both pages — a date, an advert. An element inside a line of text is ignored with the block that carries its line |
| `region` | The only element compared, without the elements to ignore it holds; absent, the whole page is |

Each element a locator matches is one zone, recognised by Delta-QA on both pages it compares. With several sizes, the zones are designated at each size. A locator that matches no element fails the check with a `ZoneNotFoundError` naming it (and the size), and nothing is sent; an element of a frame is refused.

`close()` waits for Delta-QA's result of each launch: `NEW` (a new test, without a reference yet) and `PASSED` let the test pass; `UNRESOLVED` (a difference to judge), `REJECTED` (a difference judged a bug) and `FAILED` (Delta-QA could not compare) fail it with a `VisionTestFailedError`, whose message gives the link of the commit in Delta-QA, `<app>/ci/commit/<commit>`. Closing again gives the same verdict, without asking Delta-QA again. The wait lasts 15 minutes at most; each reading of the result is bounded to 30 seconds, and one that fails — no answer, a network error, an answer 5xx — is attempted again, up to 5 times, after a pause of 1, 2, 4 then 8 seconds. An answer 4xx is never attempted again.

## Demo

The [GoodDeal practice tests](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main) hold ready-to-run tests against [GoodDeal](https://delta-qa.com/playground/), a free demo store: four journeys (an order, a declined card, the contact form, the sign-in), each with a Vision check at every step. The Vision tests run when `DELTAQA_API_KEY` is set.

| Framework | Demo |
|---|---|
| Playwright | [`js/playwright`](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/js/playwright) |
| Cypress | [`js/cypress`](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/js/cypress) |
| Puppeteer | [`js/puppeteer`](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/js/puppeteer) |
| WebdriverIO | [`js/webdriverio`](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/js/webdriverio) |
| TestCafe | [`js/testcafe`](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/js/testcafe) |
| selenium-webdriver | [`js/selenium-webdriver`](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/js/selenium-webdriver) |

## Your data

What the SDK sends — the pages your tests check and the files they use — serves only to compare them. Testing on production personal data is your responsibility: run your suites on test data.

## Errors

| Error | When |
|---|---|
| `DeltaQaConfigurationError` | A variable is missing or wrong; `variable` names it |
| `DeltaQaApiError` | Delta-QA refused a request: `code` names the cause (e.g. `API_KEY_INVALID`, `INSUFFICIENT_ROLE`, `LAUNCH_CLOSED`), `ticket` names the occurrence — quote it to the support |
| `DeltaQaUnreachableError` | No answer came from the server; `cause` says what the network said |
| `VisionTestFailedError` | Delta-QA decided a launch of the test `UNRESOLVED`, `REJECTED` or `FAILED`: `results` gives each launch, its comparison, and the link of the commit |
| `DuplicateCheckNameError` | `check` was given a name already taken in the test; nothing is sent |
| `ZoneNotFoundError` | A zone of `check` matches no element of the page; `zone` names its locator, and nothing is sent |
| `PageNavigatedError` | The page navigated during `check` — a reload of its own, a redirection — and again once its new page was taken (the check takes a page that navigates once again, when it has loaded); `url` names it, and nothing is sent |
| `LaunchResultTimeoutError` | The wait for the result of a closed launch ran out — the launch still running, or a reading Delta-QA did not answer (`unanswered`); the launch keeps running on Delta-QA, and the message gives the address of its comparison |
| `LaunchResultUnreadableError` | The 5 attempts of one reading of the result of a closed launch failed before the wait ran out; `attempts` counts them, `url` names the address read, `cause` is the last failure; the launch keeps running on Delta-QA |

## Versions

The SDK is released with Delta-QA: its version is the Delta-QA release that published it. Its compatibility is carried by the API it calls — the Vision API **v1**, `/api/vision/v1`, a frozen contract that only grows. A breaking change of the API is a v2, deployed beside v1; the SDK that calls it says so in its changelog, and v1 keeps answering until its announced end.

## Licence

Apache License 2.0 — see [LICENSE](LICENSE). Third-party components keep their own notices and licences. Calling Delta-QA requires a Delta-QA API key.

## For contributors: tests

`npm test` type-checks the sources and the tests, then runs them: the core against a local HTTP server that plays the Vision gate, the types against the contract of the API (`openapi/v1.yaml`), and the package itself (its exports, its peer dependency, its test matrix). The CI runs them on each maintained Node.js LTS line with each of the three last minor versions of Playwright.
