import { describe, expect, it } from "vitest";
import { DeltaQaConfigurationError } from "../../src/core/errors.js";
import { readApiKey, readServerUrl, SAAS_SERVER_URL } from "../../src/core/settings.js";

describe("the API key, read in the environment", () => {
  it("is DELTAQA_API_KEY", () => {
    expect(readApiKey({ DELTAQA_API_KEY: "dqa_delta" })).toBe("dqa_delta");
  });

  it("is never read in another variable", () => {
    expect(() => readApiKey({ OTHER_VENDOR_API_KEY: "dqa_other" })).toThrow(DeltaQaConfigurationError);
  });

  it("missing, fails by naming the variable to set", () => {
    const error = caught(() => readApiKey({}));

    expect(error).toBeInstanceOf(DeltaQaConfigurationError);
    expect(error).toMatchObject({ variable: "DELTAQA_API_KEY" });
    expect(error.message).toBe(
      "No Delta-QA API key: set DELTAQA_API_KEY to an API key of your workspace — Settings → Workspace → API keys in Delta-QA",
    );
  });

  it("set but empty — a CI secret that did not reach the job —, fails by naming the variable", () => {
    const error = caught(() => readApiKey({ DELTAQA_API_KEY: "" }));

    expect(error).toMatchObject({ variable: "DELTAQA_API_KEY" });
    expect(error.message).toBe("DELTAQA_API_KEY is set but empty: give it an API key of your workspace");
  });

  it("with a character an HTTP header cannot carry, fails by naming the variable, never the key", () => {
    const error = caught(() => readApiKey({ DELTAQA_API_KEY: "dqa_secret\n" }));

    expect(error).toMatchObject({ variable: "DELTAQA_API_KEY" });
    expect(error.message).toBe(
      "DELTAQA_API_KEY holds a character an HTTP header cannot carry (a space, a line break…): give it the key alone",
    );
    expect(error.message).not.toContain("dqa_secret");
  });
});

describe("the address of the Delta-QA server", () => {
  it("is the SaaS without DELTAQA_SERVER_URL", () => {
    expect(readServerUrl({})).toBe(SAAS_SERVER_URL);
    expect(SAAS_SERVER_URL).toBe("https://api.delta-qa.com");
  });

  it("is DELTAQA_SERVER_URL, without its trailing slashes", () => {
    expect(readServerUrl({ DELTAQA_SERVER_URL: "http://localhost:9327/" })).toBe("http://localhost:9327");
    expect(readServerUrl({ DELTAQA_SERVER_URL: "https://qa.example/delta//" })).toBe("https://qa.example/delta");
  });

  it("not an http(s) address, fails by naming the variable", () => {
    for (const value of ["localhost:9327", "ftp://qa.example", ""]) {
      const error = caught(() => readServerUrl({ DELTAQA_SERVER_URL: value }));

      expect(error, value).toBeInstanceOf(DeltaQaConfigurationError);
      expect(error, value).toMatchObject({ variable: "DELTAQA_SERVER_URL" });
      expect(error.message, value).toBe(
        `DELTAQA_SERVER_URL is not an http(s) address: "${value}" — give the root of the Delta-QA server, e.g. https://api.delta-qa.com`,
      );
    }
  });
});

function caught(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a failure");
}
