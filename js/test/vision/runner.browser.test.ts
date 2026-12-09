import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCli } from "../../src/cli/wait.js";
import { startSite, type LocalSite } from "../page-server.js";
import { APP_URL, startDeltaQa, type LocalDeltaQa } from "./local-delta-qa.js";

/**
 * The Vision API in Playwright Test itself: each check is sent alone under the commit the test read in
 * the variables of GitLab CI, as the README writes it, and the Playwright test never waits for a verdict;
 * then the last step of the CI (`wait --commit`) reads the commit and fails on UNRESOLVED. Playwright
 * Test runs `playwright/*.pw.ts` in a child process, against a local Delta-QA and a local site.
 */
const root = fileURLToPath(new URL("../../", import.meta.url));
const KEY = "dqa_run-n3r-key"; // gitleaks:allow — a fake key the test proves never shown
/** The commit of the run, as GitLab CI gives it to the tests of `playwright/vision.pw.ts`. */
const COMMIT = "9f8e7d6";

/** What `--reporter=json` says of each test, as far as this test reads it. */
interface JsonReport {
  suites: { specs: { title: string; tests: { results: { status: string; error?: { message?: string } }[] }[] }[] }[];
}

let site: LocalSite;
let deltaQa: LocalDeltaQa;

beforeAll(async () => {
  site = await startSite();
  site.pages.set("/cart", '<!doctype html><html><head><title>Cart</title></head><body><h1>Cart</h1></body></html>');
  deltaQa = await startDeltaQa((request, reads) => {
    if (reads < 2) {
      return { result: "RUNNING", isNew: false };
    }
    return { result: request.testKey === "cart-unresolved" ? "UNRESOLVED" : "PASSED", isNew: false };
  });
});

afterAll(async () => {
  await deltaQa?.close();
  await site?.close();
});

/** Runs Playwright Test on the specs of `playwright/`; resolves with its exit code and its output. */
function runPlaywrightTest(): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL("node_modules/@playwright/test/cli.js", `file://${root}`)), "test", "--config", "test/vision/playwright/playwright.config.ts", "--reporter=json"],
      {
        cwd: root,
        env: {
          ...process.env,
          DELTAQA_API_KEY: KEY,
          DELTAQA_SERVER_URL: deltaQa.gate.url,
          VISION_SITE_URL: site.url,
          CI: "1",
          CI_COMMIT_SHA: COMMIT,
          CI_COMMIT_BRANCH: "main",
          CI_COMMIT_TAG: undefined,
          CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: undefined,
          CI_MERGE_REQUEST_TARGET_BRANCH_NAME: undefined,
        },
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/** The first result of each test of the run, by its title. */
let status: Record<string, { status: string; error?: { message?: string } } | undefined>;
let run: { code: number | null; stdout: string; stderr: string };

describe("the Vision API in Playwright Test", () => {
  beforeAll(async () => {
    run = await runPlaywrightTest();
    const report = JSON.parse(run.stdout) as JsonReport;
    status = Object.fromEntries(
      report.suites.flatMap((suite) => suite.specs).map((spec) => [spec.title, spec.tests[0]?.results[0]] as const),
    );
  }, 120_000);

  const checkOf = (testKey: string) => deltaQa.checks.find((check) => check.request.testKey === testKey)?.request;

  it("passes each Playwright test: a check is sent alone, under the commit and the branch the test read in its CI", () => {
    expect(run.code, run.stderr).toBe(0);
    expect(status["a cart Delta-QA passes"]?.status).toBe("passed");
    expect(status["a cart with a difference to judge"]?.status).toBe("passed");
    expect(status["a Vision test opened by the fixture"]?.status).toBe("passed");
    for (const key of ["cart-passes", "cart-unresolved"]) {
      const request = checkOf(key);
      expect(request).toMatchObject({ appName: "Shop", testKey: key, name: "Cart", commit: COMMIT, branch: "main" });
      expect(request).not.toHaveProperty("tag");
      expect(request).not.toHaveProperty("baseBranch");
    }
    expect(checkOf("fixture-cart")).toMatchObject({ name: "Cart", commit: COMMIT });
    expect(deltaQa.gate.received.map((request) => `${request.method} ${request.path}`)).not.toContain(expect.stringMatching(/close|launches/));
    expect(run.stdout).not.toContain(KEY);
    expect(run.stderr).not.toContain(KEY);
  });

  it("the last step of the CI waits while the commit is RUNNING, then fails on UNRESOLVED, a line per check with its link", async () => {
    const out: string[] = [];
    const err: string[] = [];

    const code = await runCli(["wait", "--commit", COMMIT], { env: { DELTAQA_API_KEY: KEY, DELTAQA_SERVER_URL: deltaQa.gate.url }, out: (line) => out.push(line), err: (line) => err.push(line) }, { pollIntervalMs: 1 });

    expect(err).toEqual([]);
    expect(code).toBe(1);
    expect(deltaQa.reads.get(COMMIT)).toBe(2);
    // Playwright Test runs fixture.pw.ts, then vision.pw.ts: the checks come in that order.
    const [fixture, passes, unresolved] = ["fixture-cart", "cart-passes", "cart-unresolved"].map((key) => deltaQa.checks.find((check) => check.request.testKey === key)?.checkId);
    expect(out).toEqual([
      `PASSED     Fixture cart › Cart  1280×720  ${APP_URL}/comparisons/${fixture}`,
      `PASSED     Cart that passes › Cart  1280×720  ${APP_URL}/comparisons/${passes}`,
      `UNRESOLVED Cart to judge › Cart  1280×720  ${APP_URL}/comparisons/${unresolved}`,
      `Commit ${COMMIT}: UNRESOLVED`,
    ]);
  });
});
