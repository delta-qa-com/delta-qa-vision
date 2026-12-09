# Delta-QA Vision for Ruby

Delta-QA's visual regression SDK for Ruby tests on Selenium, Playwright, Ferrum, Capybara and Watir. A test sends its pages to Delta-QA, which compares each of them with the reference of the test in the same environment. Delta-QA is artificial sight: it compares the way a human eye would. A pixel-by-pixel comparison flags differences no one can see — false positives — and misses changes a person notices — false negatives. Delta-QA reports only the differences a person can see, and decides the result.

## Requirements

- Ruby 3.3 or later
- One of the frameworks below, the one your test already uses: the SDK brings none, and uses the version of your test. Minitest and RSpec both run it.

| Framework | Gem |
|---|---|
| Selenium | `selenium-webdriver` 4 |
| Playwright | `playwright-ruby-client` |
| Ferrum | `ferrum` |
| Capybara | `capybara` 3, with its Selenium driver or `cuprite` |
| Watir | `watir` 7 |

## Installation

```ruby
# Gemfile
gem "delta-qa-vision", group: :test
```

While the SDK is in beta, Bundler prefers a stable release when there is one: to take a beta, name one in
the requirement:
`gem "delta-qa-vision", ">= 0.0.1.beta2", group: :test` (or `gem install delta-qa-vision --pre`).

## Environment variables

| Variable | Purpose |
|---|---|
| `DELTAQA_API_KEY` | An API key of your workspace (`dqa_…`) whose role can edit, to send pages. An administrator creates it in *Settings → Workspace → API keys*; it is shown once. The workspace is the key's: there is no workspace setting |
| `DELTAQA_SERVER_URL` | The root of your Delta-QA server, e.g. `http://localhost:9327`; the SaaS, `https://api.delta-qa.com`, when not set |

Without a key, opening a test fails and names the variable to set. The key is sent in the `Authorization` header only: it never appears in an error message, a log or a link of the SDK.

## The Vision API

```ruby
require "delta_qa/vision"

branch = ENV["GITHUB_HEAD_REF"].to_s.empty? ? ENV["GITHUB_REF_NAME"] : ENV["GITHUB_HEAD_REF"]
DeltaQa::Vision.open(driver, id: "checkout", name: "Checkout",
                     commit: ENV.fetch("GITHUB_SHA"),
                     branch: branch,
                     base_branch: ENV["GITHUB_BASE_REF"].to_s.empty? ? nil : ENV["GITHUB_BASE_REF"]) do |vision|
  driver.navigate.to("https://shop.example/cart")
  vision.check("Cart")
  driver.find_element(id: "pay").click
  vision.check("Payment", ignore: ["#now", { id: "advert" }])
end
```

Each `check` sends its page to Delta-QA and returns without waiting for its comparison. There is nothing to close. With a block, `open` gives the test to the block and returns it; without a block, it returns the test, and you call `check` on it. `check` returns what was sent: for each size, the check's id, whether it is new, and the link of its comparison in Delta-QA.

The last step of the CI, once every test has run, waits for the result of the commit and fails when Delta-QA did not pass it — see [The last step of the CI](#the-last-step-of-the-ci).

`open` takes these keywords; `sizes:` is a list of `DeltaQa::Vision::Size.new(width, height)`:

| Setting | Meaning |
|---|---|
| `id:` | What recognises the test, with `app:`: keep it when the name changes; a new id is a new test |
| `name:` | The name Delta-QA shows the test under |
| `commit:` | **Required**: the git commit tested, its hash as the CI gives it |
| `tag:` | The git tag of the commit, shown beside it; `nil` when the commit has none — the common case |
| `branch:` | **Required**: the branch of the checks, as the CI gives it — never `nil`: the build of a tag or of a detached commit names the branch it is built for |
| `base_branch:` | The branch whose reference is used while the branch has none — the target of a pull or merge request; `nil` without one. Equal to the branch, it is not sent |
| `app:` | The application of the test, a label; optional |
| `sizes:` | The sizes the page is taken at: one check per size at each `check`, the page resized in the test's browser at each check and given back its size, its resources sent once; without it, the page's own size |

A setting given as an empty text, or a `branch:` absent or `nil`, is refused with an `ArgumentError` when the test opens, and nothing is sent. `open` sends nothing itself: the settings are kept for the checks.

## Demo

The [GoodDeal practice tests](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main) hold ready-to-run tests against [GoodDeal](https://delta-qa.com/playground/), a free demo store: four journeys (an order, a declined card, the contact form, the sign-in), each with a Vision check at every step. The Vision tests run when `DELTAQA_API_KEY` is set.

| Framework | Demo |
|---|---|
| Selenium | [`ruby/selenium`](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/ruby/selenium) |
| Capybara | [`ruby/capybara`](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/ruby/capybara) |
| Playwright | [`ruby/playwright`](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/ruby/playwright) |
| Watir | [`ruby/watir`](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/ruby/watir) |
| Ferrum | [`ruby/ferrum`](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/ruby/ferrum) |

## The commit, the tag and the branches

The SDK reads neither git nor your CI: give it the values of the run, read in the variables of your CI. `commit` and `branch` are required; the tag and the base branch are absent (`nil`) when they do not exist.

| CI | commit | tag | branch | base branch |
|---|---|---|---|---|
| GitHub Actions | `GITHUB_SHA` | `GITHUB_REF_NAME` when `GITHUB_REF_TYPE` is `tag` | `GITHUB_HEAD_REF`, else `GITHUB_REF_NAME` when `GITHUB_REF_TYPE` is `branch` | `GITHUB_BASE_REF` |
| GitLab CI | `CI_COMMIT_SHA` | `CI_COMMIT_TAG` | `CI_MERGE_REQUEST_SOURCE_BRANCH_NAME`, else `CI_COMMIT_BRANCH` | `CI_MERGE_REQUEST_TARGET_BRANCH_NAME` |
| Bitbucket Pipelines | `BITBUCKET_COMMIT` | `BITBUCKET_TAG` | `BITBUCKET_BRANCH` | `BITBUCKET_PR_DESTINATION_BRANCH` |
| Azure Pipelines | `BUILD_SOURCEVERSION` | `BUILD_SOURCEBRANCH` of the form `refs/tags/…` | `SYSTEM_PULLREQUEST_SOURCEBRANCH`, without its `refs/heads/`, else `BUILD_SOURCEBRANCH` of the form `refs/heads/…` | `SYSTEM_PULLREQUEST_TARGETBRANCH`, without its `refs/heads/` |

Machines that run the same suite in parallel share one commit by giving the same text.

## Browsers

The page is taken in **Chrome, Chromium or Edge**, through the browser's DevTools protocol, at a device pixel ratio of 1. Under another browser (Firefox, Safari), opening a test fails with an unsupported-browser error, and nothing is sent.

A check is taken from the top document of the page: under Selenium, Capybara with Selenium and Watir, switch back out of any frame (`switch_to.default_content`, the end of a `within_frame` block) before checking.

## Checks and zones

`check(name)` sends the page as the test sees it now — the live DOM, the state of its fields, its web components and its frames, and the files it uses. The name is required: it pairs the check with its reference, so keep it when the page changes. A name missing or empty is refused with an `ArgumentError`, and nothing is sent. A check sent again under the same commit, test, environment and name replaces the former one.

A check can leave **zones** out of the comparison (`ignore:`: a clock, an advert) or compare **one zone alone** (`region:`). An element to ignore inside a line of text, such as a date in a sentence, is ignored with the block that carries its line. A zone is a CSS selector (a `String`), or a locator or an element of your framework — each framework below says which. Every element a zone designates is one zone; a zone that designates none fails the check, and nothing is sent. A zone is an element of the page itself: an element inside a frame is refused.

```ruby
vision.check("Cart", ignore: ["#now"], region: "main")
```

## Frameworks

`DeltaQa::Vision.open` takes the object your test holds, and recognises its framework by it. Anything else is refused with a `TypeError`. In the examples below, `branch` is the branch of the run, read as in [The commit, the tag and the branches](#the-commit-the-tag-and-the-branches).

### Selenium

Pass the `Selenium::WebDriver::Driver` (`Selenium::WebDriver.for(:chrome)`, `(:edge)`).

```ruby
driver = Selenium::WebDriver.for(:chrome, options: Selenium::WebDriver::Chrome::Options.new(args: ["--headless=new"]))
DeltaQa::Vision.open(driver, id: "cart", name: "Cart", commit: ENV.fetch("GITHUB_SHA"), branch: branch) do |vision|
  driver.navigate.to("https://shop.example/cart")
  vision.check("Cart", ignore: ["#now", { id: "advert" }, driver.find_element(css: "aside")])
end
```

A zone is a CSS selector, a locator as `find_elements` takes it (`{ css: "#cart" }`, `{ id: "advert" }`, `{ xpath: "//aside" }`), or a `Selenium::WebDriver::Element`. A frame still receiving its document is waited for within the page load timeout of the driver (`driver.manage.timeouts.page_load`).

### Playwright

Pass the `Playwright::Page` of `playwright-ruby-client`, in a Chromium browser (`playwright.chromium`, `channel: "chrome"` or `"msedge"` included).

```ruby
# spec/cart_spec.rb (RSpec)
RSpec.describe "Cart" do
  it "looks as it did" do
    Playwright.create(playwright_cli_executable_path: "npx playwright") do |playwright|
      playwright.chromium.launch(channel: "chrome") do |browser|
        page = browser.new_page(viewport: { width: 1280, height: 720 })
        DeltaQa::Vision.open(page, id: "cart", name: "Cart", commit: ENV.fetch("GITHUB_SHA"), branch: branch) do |vision|
          page.goto("https://shop.example/cart")
          vision.check("Cart", ignore: [page.locator("#now")])
        end
      end
    end
  end
end
```

A zone is a selector (`page.locator` takes it), a `Playwright::Locator` or a `Playwright::ElementHandle`, of the page given to `open`. A frame still receiving its document is waited for within the navigation timeout of the page (`page.set_default_navigation_timeout`).

### Ferrum

Pass the `Ferrum::Browser` — the SDK follows the page it shows — or one `Ferrum::Page`.

```ruby
# test/cart_test.rb (minitest)
class CartTest < Minitest::Test
  def test_the_cart_looks_as_it_did
    browser = Ferrum::Browser.new(window_size: [1280, 720], timeout: 30)
    DeltaQa::Vision.open(browser, id: "cart", name: "Cart", commit: ENV.fetch("GITHUB_SHA"), branch: branch) do |vision|
      browser.go_to("https://shop.example/cart")
      vision.check("Cart", ignore: [browser.at_css("#now"), { xpath: "//aside" }])
    end
  ensure
    browser&.quit
  end
end
```

A zone is a CSS selector, a locator `{ css: "#cart" }` or `{ xpath: "//aside" }`, or a `Ferrum::Node`. The `timeout:` of the browser bounds each reading of the SDK in the page and the wait for a frame still receiving its document: a page whose files are slow to read needs it longer than Ferrum's 5 seconds.

### Capybara

Pass the `Capybara::Session` — `page` in a feature or system spec — driven by the Selenium driver (`:selenium_chrome_headless`, Chrome or Edge) or by Cuprite (`:cuprite`). A session without a browser, such as `rack_test`, is refused with a `TypeError`.

```ruby
# spec/features/cart_spec.rb (RSpec, Cuprite)
require "capybara/cuprite"
Capybara.javascript_driver = :cuprite

RSpec.describe "Cart", type: :feature, js: true do
  it "looks as it did" do
    DeltaQa::Vision.open(page, id: "cart", name: "Cart", commit: ENV.fetch("GITHUB_SHA"), branch: branch) do |vision|
      visit "/cart"
      vision.check("Cart", ignore: [find("#now")], region: "main")
    end
  end
end
```

A zone is a CSS selector, a `Capybara::Node::Element` (`find("#now")`), or a zone of the driver under the session (Selenium's or Ferrum's, above).

### Watir

Pass the `Watir::Browser`, under Chrome or Edge.

```ruby
# test/cart_test.rb (minitest)
class CartTest < Minitest::Test
  def test_the_cart_looks_as_it_did
    browser = Watir::Browser.new(:chrome, options: { args: ["--headless=new"] })
    DeltaQa::Vision.open(browser, id: "cart", name: "Cart", commit: ENV.fetch("GITHUB_SHA"), branch: branch) do |vision|
      browser.goto("https://shop.example/cart")
      vision.check("Cart", ignore: [browser.element(id: "now")])
    end
  ensure
    browser&.close
  end
end
```

A zone is a CSS selector, a Watir element (`browser.element(id: "now")`, `browser.div(class: "advert")`) — one that does not exist designates nothing —, or a zone of Selenium (above).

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

## Errors

| Error | When |
|---|---|
| `DeltaQa::Vision::ConfigurationError` | A variable is missing or wrong; the error names it |
| `DeltaQa::Vision::ApiError` | Delta-QA refused a request: its code names the cause (e.g. `API_KEY_INVALID`, `INSUFFICIENT_ROLE`, `PLAN_LIMIT_REACHED` once the checkpoints of the month are used), its ticket names the occurrence — quote it to the support |
| `DeltaQa::Vision::UnreachableError` | No answer came from the server; the cause says what the network said |
| `DeltaQa::Vision::UnsupportedBrowserError` | The browser is not Chrome, Chromium or Edge; nothing is opened |
| `DeltaQa::Vision::UnsupportedDensityError` | The page is shown at a device pixel ratio other than 1 |
| `ArgumentError` | A setting of `open`, or the name of `check`, is missing or empty; nothing is sent |
| `DeltaQa::Vision::ZoneNotFoundError` | A zone of `check` matches no element of the page; the error names it, and nothing is sent |
| `DeltaQa::Vision::ResourceUnreadableError` | A file the page cites could not be read, or did not come whole within 30 seconds; the error names its address |
| `DeltaQa::Vision::ResourceTooLargeError` | A file the page cites is larger than Delta-QA admits; the check is not sent |


## Your data

What the SDK sends — the pages your tests check and the files they use — serves only to compare them. Testing on production personal data is your responsibility: run your suites on test data.

To read a file the page cites and the browser cannot hand over, the SDK asks for it itself, as the browser would: with the browser's cookies for that address, its user agent and its `Referer`. Only `http` and `https` addresses are read.

## Versions

The SDK is released with Delta-QA: its version is the Delta-QA release that published it. Its compatibility is carried by the API it calls — the Vision API **v1**, `/api/vision/v1`, a frozen contract that only grows. A breaking change of the API is a v2, deployed beside v1, and v1 keeps answering until its announced end.

## Licence

Apache License 2.0 — see [LICENSE](LICENSE) and [NOTICE](NOTICE). Calling Delta-QA requires a Delta-QA API key.

Support: support@delta-qa.com · <https://delta-qa.com>
