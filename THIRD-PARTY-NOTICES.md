# Third-party notices

The capture script (`capture/delta-qa-capture.js`), which every SDK carries, bundles these components. Each one's licence travels with it, whole, at the top of the script.

| Component | Version | Licence |
|---|---|---|
| `@csstools/css-tokenizer` | 4.0.3 | MIT |
| `dom-accessibility-api` | 0.7.1 | MIT |
| `parse-srcset` | 1.0.2 | MIT |

Beyond the test framework it adapts, which the test brings, the SDKs declare these runtime dependencies, installed by the package manager and not bundled:

| SDK | Dependency | Licence |
|---|---|---|
| Java | `com.fasterxml.jackson.core:jackson-databind` | Apache-2.0 |
| .NET `DeltaQa.Vision` | `Selenium.WebDriver` | Apache-2.0 |
| .NET `DeltaQa.Vision.Playwright` | `Microsoft.Playwright` | MIT |
