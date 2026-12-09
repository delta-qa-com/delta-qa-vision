# Delta-QA Vision for .NET

Delta-QA's visual regression SDK for Selenium and Playwright. A test sends its pages to Delta-QA, each as a check, which Delta-QA compares with the check of the same name of the reference of the test in the same environment. Delta-QA is artificial sight: it compares the way a human eye would. A pixel-by-pixel comparison flags differences no one can see — false positives — and misses changes a person notices — false negatives. Delta-QA reports only the differences a person can see, and decides the result.

## Requirements

- .NET 8 or later
- On Selenium: `Selenium.WebDriver` 4.44 or later, below 5. On Playwright: `Microsoft.Playwright` 1.65 or later, below 2 (see [Playwright](#playwright)). The SDK uses the framework of your test. xUnit, NUnit and MSTest run on it.

## Installation

```bash
dotnet add package DeltaQa.Vision             # a Selenium test
dotnet add package DeltaQa.Vision.Playwright  # a Playwright test
```

While the SDK is in beta, add `--prerelease` to the command: without it, `dotnet add package` looks for a stable release only.

Each package brings its framework's adapter alone: a Playwright test pulls no Selenium, a Selenium test no Playwright. Both bring `DeltaQa.Vision.Core`, the settings, results and errors they share.

## Environment variables

| Variable | Purpose |
|---|---|
| `DELTAQA_API_KEY` | An API key of your workspace (`dqa_…`) whose role can edit, to send pages. An administrator creates it in *Settings → Workspace → API keys*; it is shown once. The workspace is the key's: there is no workspace setting |
| `DELTAQA_SERVER_URL` | The root of your Delta-QA server, e.g. `http://localhost:9327`; the SaaS, `https://api.delta-qa.com`, when not set |

Without a key, opening a test fails and names the variable to set. The key is sent in the `Authorization` header only: it never appears in an error message, a log or a link of the SDK.

## The Vision API

```csharp
using DeltaQa.Vision;
using OpenQA.Selenium;

var settings = new VisionSettings("checkout", "Checkout", Environment.GetEnvironmentVariable("GITHUB_SHA")!,
    NullIfEmpty(Environment.GetEnvironmentVariable("GITHUB_HEAD_REF")) ?? Environment.GetEnvironmentVariable("GITHUB_REF_NAME")!)
{
    BaseBranch = NullIfEmpty(Environment.GetEnvironmentVariable("GITHUB_BASE_REF")),
};
VisionTest vision = Vision.Open(driver, settings);
driver.Navigate().GoToUrl("https://shop.example/cart");
vision.Check("Cart");
driver.FindElement(By.Id("pay")).Click();
vision.Check("Payment", new CheckSettings { Ignore = ["#now", By.Id("advert")] });

static string? NullIfEmpty(string? value) => string.IsNullOrEmpty(value) ? null : value;
```

Each `Check` sends the page at once; there is nothing to close. Delta-QA compares each check while the tests go on: the result is read once, by the last step of the CI (see [The last step of the CI](#the-last-step-of-the-ci)).

`VisionSettings` takes the id, the name, the commit and the branch; the rest are init properties. `Sizes` is a list of `new Size(width, height)`:

| Setting | Meaning |
|---|---|
| `Id` | What recognises the test, with `App`: keep it when the name changes; a new id is a new test |
| `Name` | The name Delta-QA shows the test under |
| `Commit` | **Required**: the git commit tested, its hash as the CI gives it |
| `Tag` | The git tag of the commit, shown beside it; `null` when the commit has none — the common case |
| `Branch` | **Required**: the branch of the checks, as the CI gives it; never `null` — the build of a tag or a detached commit names the branch it is built for |
| `BaseBranch` | The branch whose reference is used while the branch has none — the target of a pull or merge request; `null` without one. Equal to the branch, it is not sent |
| `App` | The application of the test, a label; optional |
| `Sizes` | The sizes the page is taken at: one check per size, the page resized in the test's browser at each check and given back its size, its resources sent once; without it, the page's own size |

A setting given as an empty text is refused when the settings are built, and nothing is sent.

## Playwright

Add `DeltaQa.Vision.Playwright`. `PlaywrightVision.OpenAsync(page, settings)` opens a test on a Playwright `IPage`; its `CheckAsync` is `Check`, awaited. The settings, the checks and the errors are those of Selenium, described below. Run the browser as Chrome, Chromium or Edge — `Channel = "chrome"` takes the installed Google Chrome.

```csharp
using DeltaQa.Vision;
using Microsoft.Playwright;
using NUnit.Framework;

public class CartTest
{
    [Test]
    public async Task TheCartLooksAsItDid()
    {
        using IPlaywright playwright = await Playwright.CreateAsync();
        await using IBrowser browser = await playwright.Chromium.LaunchAsync(new() { Channel = "chrome" });
        IPage page = await browser.NewPageAsync(new() { ViewportSize = new() { Width = 1280, Height = 720 } });

        var settings = new VisionSettings("cart", "Cart", Environment.GetEnvironmentVariable("GITHUB_SHA")!,
            NullIfEmpty(Environment.GetEnvironmentVariable("GITHUB_HEAD_REF")) ?? Environment.GetEnvironmentVariable("GITHUB_REF_NAME")!);
        PlaywrightVisionTest vision = await PlaywrightVision.OpenAsync(page, settings);
        await page.GotoAsync("https://shop.example/cart");
        await vision.CheckAsync("Cart", new CheckSettings { Ignore = ["#now", page.GetByTestId("advert")] });
        await page.ClickAsync("#pay");
        await vision.CheckAsync("Payment", new CheckSettings { Region = page.Locator("main") });
    }

    private static string? NullIfEmpty(string? value) => string.IsNullOrEmpty(value) ? null : value;
}
```

With xUnit, the same body goes in a `[Fact] public async Task`. As on Selenium, there is nothing to close.

A zone on Playwright is a CSS selector (a `string`), an `ILocator` or an `IElementHandle` of the page of the test. A locator finds its elements when the check is taken: every element it finds is one zone. A locator or an element of another page is refused.

With `Sizes`, the page is resized by `SetViewportSizeAsync` and given back its size after each check. A context opened without a viewport (`ViewportSize = ViewportSize.NoViewport`) is taken at the size of its window.

## Demo

The [GoodDeal practice tests](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main) hold ready-to-run tests against [GoodDeal](https://delta-qa.com/playground/), a free demo store: four journeys (an order, a declined card, the contact form, the sign-in), each with a Vision check at every step. The Vision tests run when `DELTAQA_API_KEY` is set.

| Framework | Demo |
|---|---|
| Selenium | [`dotnet/selenium`](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/dotnet/selenium) |
| Playwright | [`dotnet/playwright`](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/dotnet/playwright) |

## The commit, the tag and the branches

The SDK reads neither git nor your CI: give it the values of the run, read in the variables of your CI. `commit` and `branch` are required; the tag and the base branch are absent (`null`) when they do not exist. The build of a tag or a detached commit names the branch it is built for.

| CI | commit | tag | branch | base branch |
|---|---|---|---|---|
| GitHub Actions | `GITHUB_SHA` | `GITHUB_REF_NAME` when `GITHUB_REF_TYPE` is `tag` | `GITHUB_HEAD_REF`, else `GITHUB_REF_NAME` when `GITHUB_REF_TYPE` is `branch` | `GITHUB_BASE_REF` |
| GitLab CI | `CI_COMMIT_SHA` | `CI_COMMIT_TAG` | `CI_MERGE_REQUEST_SOURCE_BRANCH_NAME`, else `CI_COMMIT_BRANCH` | `CI_MERGE_REQUEST_TARGET_BRANCH_NAME` |
| Bitbucket Pipelines | `BITBUCKET_COMMIT` | `BITBUCKET_TAG` | `BITBUCKET_BRANCH` | `BITBUCKET_PR_DESTINATION_BRANCH` |
| Azure Pipelines | `BUILD_SOURCEVERSION` | `BUILD_SOURCEBRANCH` of the form `refs/tags/…` | `SYSTEM_PULLREQUEST_SOURCEBRANCH`, without its `refs/heads/`, else `BUILD_SOURCEBRANCH` of the form `refs/heads/…` | `SYSTEM_PULLREQUEST_TARGETBRANCH`, without its `refs/heads/` |

Machines that run the same suite in parallel share one commit by giving the same text.

## Browsers

The page is taken in **Chrome, Chromium or Edge**, through the browser's DevTools protocol, at a device pixel ratio of 1. Under another browser (Firefox, Safari, Playwright's WebKit), opening a test fails with an unsupported-browser error, and nothing is sent.

On Selenium, a check is taken from the top document of the page: switch back out of any frame before checking. On Playwright, the page is always taken whole, its frames included.

## Checks and zones

`Check(name)` sends the page as the test sees it now — the live DOM, the state of its fields, its web components and its frames, and the files it uses. The name is required: it alone pairs a check with the check of the same name in the reference, so keep it stable across runs. A check sent again under the same commit, test, environment and name replaces the former one.

A check can leave **zones** out of the comparison (`Ignore`: a clock, an advert) or compare **one zone alone** (`Region`). An element to ignore inside a line of text, such as a date in a sentence, is ignored with the block that carries its line. A zone is a CSS selector (a `string`), a `By` or an `IWebElement` on Selenium; a CSS selector, an `ILocator` or an `IElementHandle` on Playwright. Every element a zone designates is one zone; a zone that designates none fails the check, and nothing is sent.

```csharp
vision.Check("Cart", new CheckSettings { Ignore = ["#now"], Region = "main" });
```

## The last step of the CI

Once every test of the commit has run — on every machine —, a last step of the CI waits for the result of the commit and fails the pipeline when a difference awaits a judgment:

```bash
npx @delta-qa/vision wait --commit <sha>
```

The command is the same whatever the language of your tests: it needs Node.js 22 or later on the machine of that step. The commit is `--commit`, else the variable `DELTAQA_COMMIT` — the same text the tests gave as `commit`. It reads `DELTAQA_API_KEY` and `DELTAQA_SERVER_URL` as the SDK does.

It asks Delta-QA every 5 seconds while a check of the commit is still compared, 30 minutes at most (`--timeout <seconds>` to change it). Then it prints one line per check — its result, its test, its name, its size and the link of its comparison —, the checks not rendered — those the reference holds that the commit did not send: a test that stopped before its end, a check renamed —, then the status of the commit, and exits:

| Exit code | When |
|---|---|
| `0` | `PASSED` — no difference — or `NEW` — every check new, without a reference yet: a person poses it in Delta-QA |
| `1` | `UNRESOLVED` (a difference to judge), `REJECTED` (a difference judged a bug) or `FAILED` (Delta-QA could not compare); or no check was received for the commit |
| `2` | The command was misused, a variable is missing or wrong, the wait ran out, or Delta-QA could not be read — the message says which |

A check not rendered never fails the commit: it is shown, for a person to see what is missing.

```yaml
# GitLab CI: a job of the last stage
vision-result:
  stage: .post
  image: node:22
  script: npx @delta-qa/vision wait --commit "$CI_COMMIT_SHA"
```

```yaml
# GitHub Actions: a job that needs the jobs of the tests
vision-result:
  needs: [e2e]
  runs-on: ubuntu-latest
  steps:
    - uses: actions/setup-node@v4
      with:
        node-version: 22
    - run: npx @delta-qa/vision wait --commit "$GITHUB_SHA"
      env:
        DELTAQA_API_KEY: ${{ secrets.DELTAQA_API_KEY }}
```

Each `SentCheck` returned by `Check` gives the address of its comparison in Delta-QA (`ComparisonUrl`) and whether it is new (`IsNew`).

## Errors

| Error | When |
|---|---|
| `DeltaQaConfigurationException` | A variable is missing or wrong; the error names it |
| `DeltaQaApiException` | Delta-QA refused a request: its code names the cause (e.g. `API_KEY_INVALID`, `INSUFFICIENT_ROLE`, `PLAN_LIMIT_REACHED` when the workspace has used the checkpoints its offer allows this month), its ticket names the occurrence — quote it to the support |
| `DeltaQaUnreachableException` | No answer came from the server; the cause says what the network said |
| `UnsupportedBrowserException` | The browser is not Chrome, Chromium or Edge; nothing is sent |
| `UnsupportedDensityException` | The page is shown at a device pixel ratio other than 1 |
| `ZoneNotFoundException` | A zone of `Check` matches no element of the page; the error names it, and nothing is sent |
| `ResourceUnreadableException` | A file the page cites could not be read; the error names its address |
| `ResourceTooLargeException` | A file the page cites is larger than Delta-QA admits; the check is not sent |


## Your data

What the SDK sends — the pages your tests check and the files they use — serves only to compare them. Testing on production personal data is your responsibility: run your suites on test data.

To read a file the page cites and the browser cannot hand over, the SDK asks for it itself, as the browser would: with the browser's cookies for that address, its user agent and its `Referer`. Only `http` and `https` addresses are read.

## Versions

The SDK is released with Delta-QA: its version is the Delta-QA release that published it. Its compatibility is carried by the API it calls — the Vision API **v1**, `/api/vision/v1`, a frozen contract that only grows. A breaking change of the API is a v2, deployed beside v1, and v1 keeps answering until its announced end.

## Licence

Apache License 2.0 — see [LICENSE](LICENSE) and [NOTICE](NOTICE). Calling Delta-QA requires a Delta-QA API key.

Support: support@delta-qa.com · <https://delta-qa.com>
