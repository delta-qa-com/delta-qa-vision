# Delta-QA Vision for Python

Delta-QA's visual regression SDK for Selenium and Playwright. A test sends its pages to Delta-QA, which compares each of them with the reference of the test in the same environment. Delta-QA is artificial sight: it compares the way a human eye would. A pixel-by-pixel comparison flags differences no one can see — false positives — and misses changes a person notices — false negatives. Delta-QA reports only the differences a person can see, and decides the result.

## Requirements

- Python 3.10 or later
- Selenium 4.10 or later: the SDK uses the Selenium of your test. pytest, unittest and Robot Framework (SeleniumLibrary) run on it.
- Or Playwright for Python 1.40 or later, its sync API: the SDK uses the Playwright of your test.

## Installation

```bash
pip install delta-qa-vision            # with your own Selenium
pip install "delta-qa-vision[selenium]" # with Selenium
pip install "delta-qa-vision[playwright]" # with Playwright
```

While the SDK is in beta, pip prefers a stable release when there is one: to take a beta, add `--pre` to
the command, or name one in your requirements (`delta-qa-vision>=0.0.1b2`).

## Environment variables

| Variable | Purpose |
|---|---|
| `DELTAQA_API_KEY` | An API key of your workspace (`dqa_…`) whose role can edit, to send pages. An administrator creates it in *Settings → Workspace → API keys*; it is shown once. The workspace is the key's: there is no workspace setting |
| `DELTAQA_SERVER_URL` | The root of your Delta-QA server, e.g. `http://localhost:9327`; the SaaS, `https://api.delta-qa.com`, when not set |

Without a key, opening a test fails and names the variable to set. The key is sent in the `Authorization` header only: it never appears in an error message, a log or a link of the SDK.

## The Vision API

```python
import os
import delta_qa_vision
from delta_qa_vision import CheckSettings, Size, VisionSettings
from selenium.webdriver.common.by import By

settings = VisionSettings(
    id="checkout",
    name="Checkout",
    commit=os.environ["GITHUB_SHA"],
    # GitHub Actions; under GitLab CI: CI_MERGE_REQUEST_SOURCE_BRANCH_NAME, else CI_COMMIT_BRANCH
    branch=os.environ.get("GITHUB_HEAD_REF") or (os.environ["GITHUB_REF_NAME"] if os.environ["GITHUB_REF_TYPE"] == "branch" else None),
    base_branch=os.environ.get("GITHUB_BASE_REF") or None,
)
with delta_qa_vision.open(driver, settings) as vision:
    driver.get("https://shop.example/cart")
    vision.check("Cart")
    driver.find_element(By.ID, "pay").click()
    vision.check("Payment", CheckSettings(ignore=["#now", (By.ID, "advert")]))
# closed: raises VisionTestFailedError when Delta-QA decides UNRESOLVED, REJECTED or FAILED
```

The `with` block closes the test only when its body succeeds: a test that already failed keeps its own error, and its launches are closed by Delta-QA after a delay. Without `with`, call `vision.close()`, which returns the `VisionResults` (each launch, its result, the link of its comparison and of the commit).

## Playwright

The same API takes the page of a Playwright test: give `delta_qa_vision.open` a `playwright.sync_api.Page`. The SDK picks its adapter by the type of what it is given.

```bash
pip install "delta-qa-vision[playwright]" pytest-playwright
```

```python
import os
import delta_qa_vision
from delta_qa_vision import CheckSettings, VisionSettings


def test_cart(page):  # the page fixture of pytest-playwright
    settings = VisionSettings(id="cart", name="Cart", commit=os.environ["GITHUB_SHA"],
                              branch=os.environ.get("GITHUB_HEAD_REF") or os.environ["GITHUB_REF_NAME"])  # the run of a branch
    with delta_qa_vision.open(page, settings) as vision:
        page.goto("https://shop.example/cart")
        vision.check("Cart", CheckSettings(ignore=["#now", page.get_by_test_id("advert")]))
```

Run it in Chrome, Chromium or Edge: `pytest --browser chromium`, or `--browser-channel chrome` for Google Chrome. Under Firefox or WebKit, opening the test fails with an unsupported-browser error.

Under Playwright, a zone is a selector (a `str`, in Playwright's selector syntax), a `Locator` or an `ElementHandle` of the page of the test. A locator or a handle of another page is refused. The SDK takes the page's frames itself: there is nothing to switch.

Only the sync API is supported: a page of `playwright.async_api` is refused when the test opens.

## Settings

`VisionSettings` takes these settings, each by its name; `sizes` is a list of `Size(width, height)`:

| Setting | Meaning |
|---|---|
| `id` | What recognises the test, with `app`: keep it when the name changes; a new id is a new test |
| `name` | The name Delta-QA shows the test under |
| `commit` | **Required**: the git commit tested, its hash as the CI gives it |
| `tag` | The git tag of the commit, shown beside it; `None` when the commit has none — the common case |
| `branch` | **Required**: the branch of the launch, as the CI gives it — never `None`: the build of a tag or of a detached commit names the branch it is built for |
| `base_branch` | The branch whose reference is used while the branch has none — the target of a pull or merge request; `None` without one. Equal to the branch, it is not sent |
| `app` | The application of the test, a label; optional |
| `sizes` | The sizes the page is taken at: one launch per size, the page resized in the test's browser at each check and given back its size, its resources sent once; without it, the page's own size |

A required setting left out, or a setting given as an empty text, is refused when the test opens, and nothing is sent.

## Demo

The [GoodDeal practice tests](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main) hold ready-to-run tests against [GoodDeal](https://delta-qa.com/playground/), a free demo store: four journeys (an order, a declined card, the contact form, the sign-in), each with a Vision check at every step. The Vision tests run when `DELTAQA_API_KEY` is set.

| Framework | Demo |
|---|---|
| Selenium | [`python/selenium`](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/python/selenium) |
| Playwright | [`python/playwright`](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/python/playwright) |

## The commit, the tag and the branches

The SDK reads neither git nor your CI: give it the values of the run, read in the variables of your CI. `commit` and `branch` are required; the tag and the base branch are absent (``None``) when they do not exist.

| CI | commit | tag | branch | base branch |
|---|---|---|---|---|
| GitHub Actions | `GITHUB_SHA` | `GITHUB_REF_NAME` when `GITHUB_REF_TYPE` is `tag` | `GITHUB_HEAD_REF`, else `GITHUB_REF_NAME` when `GITHUB_REF_TYPE` is `branch` | `GITHUB_BASE_REF` |
| GitLab CI | `CI_COMMIT_SHA` | `CI_COMMIT_TAG` | `CI_MERGE_REQUEST_SOURCE_BRANCH_NAME`, else `CI_COMMIT_BRANCH` | `CI_MERGE_REQUEST_TARGET_BRANCH_NAME` |
| Bitbucket Pipelines | `BITBUCKET_COMMIT` | `BITBUCKET_TAG` | `BITBUCKET_BRANCH` | `BITBUCKET_PR_DESTINATION_BRANCH` |
| Azure Pipelines | `BUILD_SOURCEVERSION` | `BUILD_SOURCEBRANCH` of the form `refs/tags/…` | `SYSTEM_PULLREQUEST_SOURCEBRANCH`, without its `refs/heads/`, else `BUILD_SOURCEBRANCH` of the form `refs/heads/…` | `SYSTEM_PULLREQUEST_TARGETBRANCH`, without its `refs/heads/` |

The build of a tag or of a detached commit has no branch variable: give the branch it is built for. Machines that run the same suite in parallel share one commit by giving the same text.

## Browsers

The page is taken in **Chrome, Chromium or Edge**, through the browser's DevTools protocol, at a device pixel ratio of 1. Under another browser (Firefox, Safari), opening a test fails with an unsupported-browser error, and nothing is sent.

Under Selenium, a check is taken from the top document of the page: switch back out of any frame before checking.

## Checks and zones

`check(name)` sends the page as the test sees it now — the live DOM, the state of its fields, its web components and its frames, and the files it uses. Every check of a test has its own name: a name already taken is refused, and nothing is sent.

A check can leave **zones** out of the comparison (`ignore`: a clock, an advert) or compare **one zone alone** (`region`). An element to ignore inside a line of text, such as a date in a sentence, is ignored with the block that carries its line. Under Selenium, a zone is a CSS selector (a `str`), a locator tuple such as `(By.ID, "advert")` or a `WebElement`; under Playwright, see [Playwright](#playwright). Every element a zone designates is one zone; a zone that designates none fails the check, and nothing is sent.

```python
vision.check("Cart", CheckSettings(ignore=["#now"], region="main"))
```

## The verdict

`close()` closes every launch of the test and waits for Delta-QA's result (at most 15 minutes):

| Result | The test |
|---|---|
| `NEW` | Passes: a new test, without a reference — a new test is never a failure; a person poses its reference in Delta-QA |
| `PASSED` | Passes: the same pages as the reference |
| `UNRESOLVED` | Fails: a difference waits for a person's judgment — the message gives the link of the commit in Delta-QA |
| `REJECTED` | Fails: a difference was judged a bug |
| `FAILED` | Fails: Delta-QA could not compare the pages |

A second call to `close()` gives the same results, or the same failure, without asking Delta-QA again.

## Errors

| Error | When |
|---|---|
| `DeltaQaConfigurationError` | A variable is missing or wrong; the error names it |
| `DeltaQaApiError` | Delta-QA refused a request: its code names the cause (e.g. `API_KEY_INVALID`, `INSUFFICIENT_ROLE`, `LAUNCH_CLOSED`, `PLAN_LIMIT_REACHED`), its ticket names the occurrence — quote it to the support |
| `DeltaQaUnreachableError` | No answer came from the server; the cause says what the network said |
| `UnsupportedBrowserError` | The browser is not Chrome, Chromium or Edge; nothing is opened |
| `UnsupportedDensityError` | The page is shown at a device pixel ratio other than 1 |
| `DuplicateCheckNameError` | `check` was given a name already taken in the test; nothing is sent |
| `ZoneNotFoundError` | A zone of `check` matches no element of the page; the error names it, and nothing is sent |
| `ResourceUnreadableError` | A file the page cites could not be read, or did not come whole within 30 seconds; the error names its address |
| `ResourceTooLargeError` | A file the page cites is larger than Delta-QA admits; the check is not sent |
| `LaunchResultTimeoutError` | The wait for a result ran out; the launch keeps running on Delta-QA, and the message gives the address of its comparison |
| `VisionTestFailedError` | Delta-QA decided a launch `UNRESOLVED`, `REJECTED` or `FAILED`: the results give each launch, its comparison, and the link of the commit |

Every error is importable from `delta_qa_vision`.

## Your data

What the SDK sends — the pages your tests check and the files they use — serves only to compare them. Testing on production personal data is your responsibility: run your suites on test data.

To read a file the page cites and the browser cannot hand over, the SDK asks for it itself, as the browser would: with the browser's cookies for that address, its user agent and its `Referer`. Only `http` and `https` addresses are read.

## Versions

The SDK is released with Delta-QA: its version is the Delta-QA release that published it. Its compatibility is carried by the API it calls — the Vision API **v1**, `/api/vision/v1`, a frozen contract that only grows. A breaking change of the API is a v2, deployed beside v1, and v1 keeps answering until its announced end.

## Licence

Apache License 2.0 — see [LICENSE](LICENSE) and [NOTICE](NOTICE). Calling Delta-QA requires a Delta-QA API key.

Support: support@delta-qa.com · <https://delta-qa.com>
