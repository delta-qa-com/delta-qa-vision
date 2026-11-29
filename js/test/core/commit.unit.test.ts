import { describe, expect, it } from "vitest";
import { commitUrl } from "../../src/core/commit.js";
import type { LaunchResult } from "../../src/core/contract.js";

const read = (comparisonUrl: string): LaunchResult => ({ launchId: "cmp-7", result: "UNRESOLVED", isNew: false, comparisonUrl });

describe("the commit of a launch", () => {
  it("links to <app>/ci/commit/<commit>, the application read from the comparison of the launch", () => {
    expect(commitUrl(read("https://app.delta-qa.com/comparisons/cmp-7"), "a1b2c3d")).toBe("https://app.delta-qa.com/ci/commit/a1b2c3d");
    expect(commitUrl(read("http://localhost:9327/comparisons/cmp-7"), "v2.3")).toBe("http://localhost:9327/ci/commit/v2.3");
  });

  it("encodes the commit as one segment of the address: a commit with a slash stays one segment", () => {
    expect(commitUrl(read("https://qa.corp.example/delta/comparisons/cmp-7"), "release/2.3 #1")).toBe(
      "https://qa.corp.example/delta/ci/commit/release%2F2.3%20%231",
    );
  });

  it("refuses to compose a link from a comparison it does not recognise, naming it", () => {
    expect(() => commitUrl(read("https://app.delta-qa.com/reports/cmp-7"), "a1b2c3d")).toThrow(
      "Delta-QA gave launch cmp-7 the comparison address https://app.delta-qa.com/reports/cmp-7, not <app>/comparisons/cmp-7",
    );
  });
});
