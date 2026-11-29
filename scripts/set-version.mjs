// Writes the version of a release into the manifest of every SDK. In git, each manifest stays at 0.0.0:
// the release tag alone gives the version (.github/workflows/build.yml). PHP has no version in its
// manifest: Packagist reads it from the tag of the mirror.
//
// Usage: node scripts/set-version.mjs X.Y.Z[-alphaN|-betaN|-rcN]
// A prerelease (0.1.0-beta1), of the kinds every registry reads as one, is written as each reads it:
// RubyGems would rewrite a hyphen as .pre., and reads 0.1.0.beta1 as a prerelease; the others take
// the hyphen (PyPI normalizes it to 0.1.0b1).
import { readFileSync, writeFileSync } from "node:fs";

const [version] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+(-(alpha|beta|rc)\d+)?$/.test(version ?? "")) {
  fail(`Give the version as X.Y.Z or X.Y.Z-alphaN, -betaN, -rcN, not ${JSON.stringify(version)}`);
}
const gemVersion = version.replace("-", ".");

// Each manifest, and the exact text that holds its version: found once, or the release stops.
const manifests = [
  ["js/package.json", '"version": "0.0.0"', `"version": "${version}"`],
  ["java/pom.xml", "    <version>0.0.0</version>", `    <version>${version}</version>`],
  ["python/pyproject.toml", 'version = "0.0.0"', `version = "${version}"`],
  ["ruby/delta-qa-vision.gemspec", 'spec.version = "0.0.0"', `spec.version = "${gemVersion}"`],
  ["dotnet/src/DeltaQa.Vision.Core/DeltaQa.Vision.Core.csproj", "<Version>0.0.0</Version>", `<Version>${version}</Version>`],
  ["dotnet/src/DeltaQa.Vision/DeltaQa.Vision.csproj", "<Version>0.0.0</Version>", `<Version>${version}</Version>`],
  ["dotnet/src/DeltaQa.Vision.Playwright/DeltaQa.Vision.Playwright.csproj", "<Version>0.0.0</Version>", `<Version>${version}</Version>`],
];

for (const [path, placeholder, replacement] of manifests) {
  const file = new URL(`../${path}`, import.meta.url);
  const text = readFileSync(file, "utf8");
  const found = text.split(placeholder).length - 1;
  if (found !== 1) {
    fail(`${path} holds ${placeholder} ${found} times, not once: its version cannot be set`);
  }
  writeFileSync(file, text.replace(placeholder, replacement));
  console.log(`${path} ${replacement.trim()}`);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
