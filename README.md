# Delta-QA Vision SDKs

Delta-QA's visual regression SDKs. A test sends its pages to Delta-QA, which compares each of them with the reference of the test in the same environment. Delta-QA is artificial sight: it compares the way a human eye would. A pixel-by-pixel comparison flags differences no one can see — false positives — and misses changes a person notices — false negatives. Delta-QA reports only the differences a person can see, and decides the result. Every SDK has the same API — `open`, `check`, `close` — and sends the same files for the same page.

| Language | Package | Frameworks | Documentation |
|---|---|---|---|
| JavaScript / TypeScript | `@delta-qa/vision` (npm) | Playwright, Puppeteer, WebdriverIO, selenium-webdriver, Cypress, TestCafe | [js/README.md](js/README.md) |
| Java | `com.delta-qa:delta-qa-vision-sdk-java` (Maven Central) | Selenium, Playwright | [java/README.md](java/README.md) |
| Python | `delta-qa-vision` (PyPI) | Selenium, Playwright | [python/README.md](python/README.md) |
| .NET | `DeltaQa.Vision`, `DeltaQa.Vision.Playwright` (NuGet) | Selenium, Playwright | [dotnet/README.md](dotnet/README.md) |
| Ruby | `delta-qa-vision` (RubyGems) | Selenium, Playwright, Ferrum, Capybara, Watir | [ruby/README.md](ruby/README.md) |
| PHP | `delta-qa/vision` (Packagist) | php-webdriver | [php/README.md](php/README.md) |

Pages are taken in **Chrome, Chromium or Edge**. Each SDK reads its API key in `DELTAQA_API_KEY`.

> [!TIP]
> **Working with an AI agent?** Claude Code, Cursor and other MCP clients can create, replay and verify your Delta-QA scenarios. Add the server, then authorize the agent in your browser — no key to copy (an API key still serves an agent without a browser):
>
> ```bash
> claude mcp add --transport http delta-qa https://app.delta-qa.com/api/mcp/v1
> ```
>
> [How to connect an agent →](https://delta-qa.com/en/mcp-server/)

## Demos

Each SDK has ready-to-run tests in the [GoodDeal practice tests](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main), against a free demo store, one folder per framework: four journeys, each with a Vision check at every step.

| Language | Demos |
|---|---|
| JavaScript / TypeScript | [Playwright](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/js/playwright), [Cypress](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/js/cypress), [Puppeteer](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/js/puppeteer), [WebdriverIO](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/js/webdriverio), [TestCafe](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/js/testcafe), [selenium-webdriver](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/js/selenium-webdriver) |
| Java | [Selenium](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/java/selenium), [Playwright](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/java/playwright) |
| Python | [Selenium](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/python/selenium), [Playwright](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/python/playwright) |
| .NET | [Selenium](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/dotnet/selenium), [Playwright](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/dotnet/playwright) |
| Ruby | [Selenium](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/ruby/selenium), [Capybara](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/ruby/capybara), [Playwright](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/ruby/playwright), [Watir](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/ruby/watir), [Ferrum](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/ruby/ferrum) |
| PHP | [php-webdriver](https://github.com/delta-qa-com/gooddeal-practice-tests/tree/main/php/selenium) |

## The repository

| Folder | What it holds |
|---|---|
| `js/`, `java/`, `python/`, `dotnet/`, `ruby/`, `php/` | One SDK each, with its own build and tests |
| `capture/` | The capture script every SDK carries, as Delta-QA builds it — never edited here |
| `contract/` | The contract of the Vision API v1 (`openapi/v1.yaml`) and the SHA-256 vectors every SDK is held to — never edited here |
| `brand/` | The Delta-QA logos and brand colours, the same in every Delta-QA repository — never edited here |

`capture/` and `contract/` change only with a Delta-QA release. Every SDK's tests read them: a change of the API or of the script that an SDK does not follow fails its tests.

## Licence

Apache License 2.0 — see [LICENSE](LICENSE) and [NOTICE](NOTICE). The components the capture script bundles keep their own licences: see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

Support: support@delta-qa.com · <https://delta-qa.com>
