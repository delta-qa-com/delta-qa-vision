# Changelog

The Delta-QA Vision SDKs share one version: each release publishes the six SDKs at that version.

## 1.0.3 — 2026-12-26

The first stable release of the Delta-QA Vision SDKs, after 0.0.1-rc2. The API — `open`, `check`, `close` — is the same in every language, and stays.

| Language | Package | Install |
|---|---|---|
| JavaScript / TypeScript | `@delta-qa/vision` | `npm install --save-dev @delta-qa/vision` |
| Java | `com.delta-qa:delta-qa-vision-sdk-java` | Maven Central, version `1.0.3` |
| Python | `delta-qa-vision` | `pip install delta-qa-vision` |
| .NET | `DeltaQa.Vision`, `DeltaQa.Vision.Playwright` | `dotnet add package DeltaQa.Vision` |
| Ruby | `delta-qa-vision` | `gem "delta-qa-vision", group: :test` |
| PHP | `delta-qa/vision` | `composer require --dev delta-qa/vision` |

### Changes since 0.0.1-rc2

- The capture script every SDK carries is the one Delta-QA ships today.
- The API contract describes the title of a page (as the browser gives it, empty when there is none) and points AI agents to the Delta-QA MCP server.
- The documentation no longer asks for a prerelease: `npm install`, `pip install`, `dotnet add package`, `composer require` and Bundler take 1.0.3 as they are.

### Upgrading from 0.0.1-rc2

Nothing to change in a test: set the version to `1.0.3`, and remove `--pre`, `--prerelease`, `@beta` or a `>= 0.0.1…` requirement if you had added one.
