import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../../src/cli/wait.js";
import type { CommitCheck, CommitDetail } from "../../src/core/contract.js";
import { routes, startGate, type Answer, type LocalGate } from "../gate-server.js";

/**
 * `npx @delta-qa/vision wait --commit <sha>`, the last step of a CI: played against a local gate, its
 * lines and its exit code read as a CI reads them.
 */
const KEY = "dqa_w41t-key"; // gitleaks:allow — a fake key the tests prove never shown
const APP = "https://app.delta-qa.example";
const ENVIRONMENT = { browser: "CHROMIUM", width: 1280, height: 720, language: "en-US", timezone: "UTC", colorScheme: "LIGHT" } as const;

function checkOf(result: string, overrides: Partial<CommitCheck> = {}): CommitCheck {
  return {
    checkId: "chk-1",
    name: "Cart",
    testKey: "checkout",
    testName: "Checkout",
    environment: ENVIRONMENT,
    browser: "CHROMIUM",
    branch: "main",
    result,
    isNew: result === "NEW",
    comparisonUrl: `${APP}/comparisons/chk-1`,
    ...overrides,
  };
}

function detailOf(status: string, checks: CommitCheck[] = [checkOf(status)], overrides: Partial<CommitDetail> = {}): CommitDetail {
  return { commit: "a1b2c3d", tags: [], firstScanAt: "2026-01-01T00:00:00Z", status, checks, notRendered: [], ...overrides };
}

let gate: LocalGate | undefined;

afterEach(async () => {
  vi.useRealTimers();
  await gate?.close();
  gate = undefined;
});

/** Runs the command against `local`, its readings at once; resolves with its exit code and its two streams. */
async function wait(args: string[], local: LocalGate | undefined, env: Record<string, string | undefined> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(
    args,
    { env: { DELTAQA_API_KEY: KEY, ...(local === undefined ? {} : { DELTAQA_SERVER_URL: local.url }), ...env }, out: (line) => out.push(line), err: (line) => err.push(line) },
    { pollIntervalMs: 1 },
  );
  return { code, out, err };
}

/** A gate whose commit a1b2c3d answers each of `answers` in turn, the last one again. */
async function commitAnswering(...answers: Answer[]): Promise<LocalGate> {
  return startGate(routes({ "GET /api/vision/v1/commits/a1b2c3d": () => (answers.length > 1 ? (answers.shift() as Answer) : (answers[0] as Answer)) }));
}

describe("wait --commit", () => {
  it("reads the commit while it is RUNNING, then prints a line per check, the checks not rendered and the status — with the key alone", async () => {
    gate = await commitAnswering(
      { status: 200, body: detailOf("RUNNING", [checkOf("RUNNING")]) },
      { status: 200, body: detailOf("RUNNING", [checkOf("RUNNING")]) },
      {
        status: 200,
        body: detailOf("PASSED", [checkOf("PASSED"), checkOf("NEW", { checkId: "chk-2", name: "Basket", environment: { ...ENVIRONMENT, width: 375, height: 667 }, comparisonUrl: `${APP}/comparisons/chk-2` })], {
          notRendered: [{ testKey: "checkout", testName: "Checkout", environment: ENVIRONMENT, browser: "CHROMIUM", name: "Payment" }],
        }),
      },
    );

    const run = await wait(["wait", "--commit", "a1b2c3d"], gate);

    expect(run.err).toEqual([]);
    expect(run.code).toBe(0);
    expect(gate.received).toHaveLength(3);
    for (const request of gate.received) {
      expect(request.headers.authorization).toBe(`Bearer ${KEY}`);
    }
    expect(run.out).toEqual([
      `PASSED     Checkout › Cart  1280×720  ${APP}/comparisons/chk-1`,
      `NEW        Checkout › Basket  375×667  ${APP}/comparisons/chk-2`,
      "Not rendered — held by the reference, not sent by this commit:",
      "-          Checkout › Payment  1280×720",
      "Commit a1b2c3d: PASSED",
    ]);
  });

  it.each<[string, number]>([
    ["PASSED", 0],
    ["NEW", 0],
    ["UNRESOLVED", 1],
    ["REJECTED", 1],
    ["FAILED", 1],
    ["A_STATUS_ADDED_SINCE", 1],
  ])("exits on %s with %i", async (status, code) => {
    gate = await commitAnswering({ status: 200, body: detailOf(status) });

    const run = await wait(["wait", "--commit", "a1b2c3d"], gate);

    expect(run.code).toBe(code);
    expect(run.out.at(-1)).toBe(`Commit a1b2c3d: ${status}`);
  });

  it("reads the commit in DELTAQA_COMMIT when --commit is not given", async () => {
    gate = await commitAnswering({ status: 200, body: detailOf("PASSED") });

    const run = await wait(["wait"], gate, { DELTAQA_COMMIT: "a1b2c3d" });

    expect(run.code).toBe(0);
  });

  it("prefers --commit to DELTAQA_COMMIT", async () => {
    gate = await commitAnswering({ status: 200, body: detailOf("PASSED") });

    const run = await wait(["wait", "--commit", "a1b2c3d"], gate, { DELTAQA_COMMIT: "other" });

    expect(run.code).toBe(0);
  });

  it.each<[string, Record<string, string>]>([
    ["no --commit nor DELTAQA_COMMIT", {}],
    ["an empty DELTAQA_COMMIT", { DELTAQA_COMMIT: "" }],
  ])("refuses %s with 2, asking nothing of Delta-QA", async (_what, env) => {
    gate = await startGate(routes({}));

    const run = await wait(["wait"], gate, env);

    expect(run.code).toBe(2);
    expect(run.err.join("\n")).toContain("No commit to wait for: give --commit <sha>, or set DELTAQA_COMMIT");
    expect(gate.received).toEqual([]);
  });

  it("fails with 1 on a commit Delta-QA received no check for (COMMIT_NOT_FOUND), saying so", async () => {
    gate = await commitAnswering({
      status: 404,
      body: { code: "COMMIT_NOT_FOUND", message: "No such commit.", params: { commit: "a1b2c3d" }, ticket: "#3.0-c1" },
    });

    const run = await wait(["wait", "--commit", "a1b2c3d"], gate);

    expect(run.code).toBe(1);
    expect(run.out).toEqual([]);
    expect(run.err.join("\n")).toContain("Delta-QA: no check was received for commit a1b2c3d");
    expect(run.err.join("\n")).toContain("(ticket #3.0-c1)");
  });

  it("is bounded by --timeout: a commit still RUNNING exits 2, naming the wait", async () => {
    // The time of the wait is the test's: each reading answers RUNNING, then half the bound passes.
    vi.useFakeTimers({ toFake: ["Date"] });
    gate = await startGate(
      routes({
        "GET /api/vision/v1/commits/a1b2c3d": () => {
          vi.setSystemTime(Date.now() + 5_000);
          return { status: 200, body: detailOf("RUNNING") };
        },
      }),
    );

    const run = await wait(["wait", "--commit", "a1b2c3d", "--timeout", "10"], gate);

    expect(run.code).toBe(2);
    expect(run.err).toEqual(["Commit a1b2c3d is still RUNNING after the 10 s of the wait (--timeout): Delta-QA keeps comparing its checks"]);
    expect(gate.received).toHaveLength(2);
  });

  it("is bounded even when Delta-QA never answers a reading", async () => {
    gate = await commitAnswering({ status: 200, hang: true });
    const started = Date.now();

    const run = await wait(["wait", "--commit", "a1b2c3d", "--timeout", "0.2"], gate);

    expect(Date.now() - started).toBeLessThan(2_000);
    expect(run.code).toBe(2);
    expect(run.err).toEqual(["Commit a1b2c3d: Delta-QA did not answer the reading of its result within the 0.2 s of the wait (--timeout)"]);
  });

  it("exits 2 on another refusal, never swallowed, never showing the key", async () => {
    gate = await commitAnswering({
      status: 401,
      body: { code: "API_KEY_INVALID", message: `Unknown key ${KEY}`, params: {}, ticket: "#3.0-k" },
    });

    const run = await wait(["wait", "--commit", "a1b2c3d"], gate);

    expect(run.code).toBe(2);
    expect(run.err.join("\n")).toContain("API_KEY_INVALID — Unknown key [API key]");
    expect(run.err.join("\n")).not.toContain(KEY);
  });

  it("exits 2 when Delta-QA is unreachable", async () => {
    const closed = await startGate(routes({}));
    await closed.close();

    const run = await wait(["wait", "--commit", "a1b2c3d"], closed);

    expect(run.code).toBe(2);
    expect(run.err.join("\n")).toMatch(/^Delta-QA unreachable: GET /);
  });

  it("exits 2 without DELTAQA_API_KEY, naming the variable", async () => {
    const out: string[] = [];
    const err: string[] = [];

    const code = await runCli(["wait", "--commit", "a1b2c3d"], { env: {}, out: (line) => out.push(line), err: (line) => err.push(line) });

    expect(code).toBe(2);
    expect(err.join("\n")).toContain("set DELTAQA_API_KEY");
  });

  it.each<[string, string[], string]>([
    ["no command", [], "No command given"],
    ["an unknown command", ["close"], "Unknown command: close"],
    ["an unknown option", ["wait", "--commit", "a1", "--branch", "main"], "--branch"],
    ["a timeout that is not a number", ["wait", "--commit", "a1", "--timeout", "soon"], '--timeout is a number of seconds above 0, got "soon"'],
    ["a timeout of 0", ["wait", "--commit", "a1", "--timeout", "0"], '--timeout is a number of seconds above 0, got "0"'],
  ])("refuses %s with 2 and the usage", async (_what, args, message) => {
    const run = await wait(args, undefined);

    expect(run.code).toBe(2);
    expect(run.err.join("\n")).toContain(message);
    expect(run.err.join("\n")).toContain("Usage: npx @delta-qa/vision wait --commit <sha> [--timeout <seconds>]");
  });

  it("prints its usage on --help, and exits 0", async () => {
    const run = await wait(["--help"], undefined);

    expect(run.code).toBe(0);
    expect(run.out).toEqual(["Usage: npx @delta-qa/vision wait --commit <sha> [--timeout <seconds>]"]);
  });
});
