import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startSite, type LocalSite } from "../page-server.js";
import { APP_URL, startDeltaQa, type LocalDeltaQa } from "./local-delta-qa.js";

/**
 * The Vision API in Playwright Test itself: `close` fails the Playwright test on UNRESOLVED,
 * the report giving the link of the commit the test read in the variables of GitLab CI, as the README
 * writes it; PASSED lets it pass; the fixture
 * closes a Vision test left open after the test, in the time of the teardown. Playwright Test runs
 * `playwright/*.pw.ts` in a child process, against a local Delta-QA and a local site.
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
  deltaQa = await startDeltaQa((request, launch) => {
    if (request.testKey === "fixture-slow-verdict") {
      return { result: launch.reads < 2 ? "RUNNING" : "UNRESOLVED", isNew: false };
    }
    return { result: ["cart-unresolved", "fixture-unresolved"].includes(request.testKey) ? "UNRESOLVED" : "PASSED", isNew: false };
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

  const launchOf = (testKey: string) => deltaQa.launches.find((launch) => launch.request.testKey === testKey);

  it("fails the Playwright test on UNRESOLVED with the link of the commit the test read in its CI, passes on PASSED", () => {
    expect(run.code, run.stderr).toBe(1);
    expect(status["a cart Delta-QA passes"]?.status).toBe("passed");
    expect(status["a cart with a difference to judge"]?.status).toBe("failed");
    expect(status["a cart with a difference to judge"]?.error?.message).toContain(
      `VisionTestFailedError: Delta-QA: the Vision test "Cart to judge" did not pass — 1280×720: UNRESOLVED. Judge it in Delta-QA: ${APP_URL}/ci/commit/${COMMIT}`,
    );
    for (const key of ["cart-passes", "cart-unresolved"]) {
      const request = launchOf(key)?.request;
      expect(request).toMatchObject({ commit: COMMIT, branch: "main" });
      expect(request).not.toHaveProperty("tag");
      expect(request).not.toHaveProperty("baseBranch");
    }
    expect(run.stdout).not.toContain(KEY);
    expect(run.stderr).not.toContain(KEY);
  });

  it("the fixture closes a Vision test left open after the test and fails it on UNRESOLVED with the link of the commit; PASSED lets it pass", () => {
    expect(status["a forgotten close Delta-QA passes"]?.status).toBe("passed");
    expect(launchOf("fixture-passes")?.closed).toBe(true);
    expect(status["a forgotten close with a difference to judge"]?.status).toBe("failed");
    expect(status["a forgotten close with a difference to judge"]?.error?.message).toContain(
      `VisionTestFailedError: Delta-QA: the Vision test "Forgotten to judge" did not pass — 1280×720: UNRESOLVED. Judge it in Delta-QA: ${APP_URL}/ci/commit/f1x`,
    );
  });

  it("the fixture does not close again a Vision test the developer closed", () => {
    expect(status["a Vision test closed by the developer is not closed again"]?.status).toBe("passed");
    const closes = deltaQa.gate.received.filter((request) => request.path.endsWith(`/launches/${launchOf("fixture-closed")?.launchId}/close`));
    expect(closes).toHaveLength(1);
  });

  it("the fixture waits for the verdict in the time of the teardown, not that of the test's body", () => {
    const slow = status["a forgotten close waited for in the time of the teardown"];
    expect(slow?.status).toBe("failed");
    expect(slow?.error?.message).toContain('the Vision test "Slow verdict" did not pass — 1280×720: UNRESOLVED');
    expect(launchOf("fixture-slow-verdict")?.reads).toBe(2);
  });
});
