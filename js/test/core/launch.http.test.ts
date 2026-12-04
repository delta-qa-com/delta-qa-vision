import { inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LaunchResult, OpenLaunchRequest, Result } from "../../src/core/contract.js";
import { DeltaQaApiError, DeltaQaUnreachableError, LaunchResultTimeoutError, LaunchResultUnreadableError } from "../../src/core/errors.js";
import { VisionGate } from "../../src/core/gate.js";
import { OpenedLaunch, openLaunch } from "../../src/core/launch.js";
import { routes, startGate, type Answer, type LocalGate } from "../gate-server.js";

const KEY = "dqa_s3cr3t-key"; // gitleaks:allow — a fake key the tests prove never shown
const FAST = { timeoutMs: 5_000, pollIntervalMs: 1 };
/** A wait whose failed readings are attempted again at once — the bound of each reading kept short. */
const FAST_READS = { ...FAST, readTimeoutMs: 1_000, readRetryDelayMs: 1 };

const REQUEST: OpenLaunchRequest = {
  appName: "Shop",
  testKey: "checkout",
  testName: "Checkout",
  environment: { browser: "CHROMIUM", width: 1280, height: 720, language: "fr-FR", timezone: "Europe/Paris", colorScheme: "LIGHT" },
  commit: "a1b2c3d",
  tag: "v2.3",
  branch: "feature/cart",
};

function result(value: Result, overrides: Partial<LaunchResult> = {}): LaunchResult {
  return { launchId: "cmp-1", result: value, isNew: false, comparisonUrl: "https://app.delta-qa.example/comparisons/cmp-1", ...overrides };
}

let gate: LocalGate | undefined;

afterEach(async () => {
  await gate?.close();
  gate = undefined;
});

/** A gate reached through the environment, as a test of a CI reaches it. */
function connect(local: LocalGate): VisionGate {
  return VisionGate.fromEnvironment({ DELTAQA_API_KEY: KEY, DELTAQA_SERVER_URL: local.url });
}

describe("a launch, opened then closed", () => {
  it("opens, closes, then reads the result until it is terminal — with the key alone, no workspace", async () => {
    const reads = [result("RUNNING"), result("RUNNING"), result("UNRESOLVED")];
    gate = await startGate(
      routes({
        "POST /api/vision/v1/launches": () => ({ status: 201, body: { launchId: "cmp-1", isNew: false, comparedTo: { from: "BRANCH", branch: "main" } } }),
        "POST /api/vision/v1/launches/cmp-1/close": () => ({ status: 202 }),
        "GET /api/vision/v1/launches/cmp-1": () => ({ status: 200, body: reads.shift() }),
      }),
    );

    const launch = await openLaunch(connect(gate), REQUEST);
    const read = await launch.close(FAST);

    expect(launch).toMatchObject({ launchId: "cmp-1", isNew: false, comparedTo: { from: "BRANCH", branch: "main" } });
    expect(read).toEqual(result("UNRESOLVED"));
    expect(gate.received.map((request) => `${request.method} ${request.path}`)).toEqual([
      "POST /api/vision/v1/launches",
      "POST /api/vision/v1/launches/cmp-1/close",
      "GET /api/vision/v1/launches/cmp-1",
      "GET /api/vision/v1/launches/cmp-1",
      "GET /api/vision/v1/launches/cmp-1",
    ]);
    expect(gate.received[0]?.body).toEqual(REQUEST);
    expect(gate.received[0]?.headers).toMatchObject({ authorization: `Bearer ${KEY}`, "content-type": "application/json" });
    for (const request of gate.received) {
      expect(request.headers.authorization).toBe(`Bearer ${KEY}`);
    }
  });

  it.each<Result>(["NEW", "PASSED", "UNRESOLVED", "REJECTED", "FAILED"])("ends the wait on %s, as Delta-QA decided it", async (value) => {
    gate = await startGate(
      routes({
        "POST /api/vision/v1/launches": () => ({ status: 201, body: { launchId: "cmp-1", isNew: value === "NEW" } }),
        "POST /api/vision/v1/launches/cmp-1/close": () => ({ status: 202 }),
        "GET /api/vision/v1/launches/cmp-1": () => ({ status: 200, body: result(value) }),
      }),
    );

    const read = await (await openLaunch(connect(gate), REQUEST)).close(FAST);

    expect(read.result).toBe(value);
    expect(gate.received).toHaveLength(3);
  });

  it("reaches a server under a path, its address given with a trailing slash", async () => {
    gate = await startGate(
      routes({
        "POST /delta/api/vision/v1/launches": () => ({ status: 201, body: { launchId: "cmp/1", isNew: true } }),
        "POST /delta/api/vision/v1/launches/cmp%2F1/close": () => ({ status: 202 }),
        "GET /delta/api/vision/v1/launches/cmp%2F1": () => ({ status: 200, body: result("NEW", { launchId: "cmp/1" }) }),
      }),
    );

    const local = VisionGate.fromEnvironment({ DELTAQA_API_KEY: KEY, DELTAQA_SERVER_URL: `${gate.url}/delta/` });
    const read = await (await openLaunch(local, REQUEST)).close(FAST);

    expect(read.result).toBe("NEW");
  });
});

describe("the wait for the result", () => {
  it("is bounded: a launch still RUNNING fails by naming the wait, its bound and the comparison to open", async () => {
    // The time of the wait is the test's: each reading answers RUNNING, then half the bound passes.
    // The bound ends after the second reading, however slow the machine.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      gate = await startGate(
        routes({
          "POST /api/vision/v1/launches/cmp-1/close": () => ({ status: 202 }),
          "GET /api/vision/v1/launches/cmp-1": () => {
            vi.setSystemTime(Date.now() + 5_000);
            return { status: 200, body: result("RUNNING") };
          },
        }),
      );
      const launch = openedWithoutRequest(connect(gate));

      const error = await launch.close({ timeoutMs: 10_000, pollIntervalMs: 5 }).catch((thrown: unknown) => thrown);

      expect(error).toBeInstanceOf(LaunchResultTimeoutError);
      expect(error).toMatchObject({ launchId: "cmp-1", timeoutMs: 10_000, lastResult: result("RUNNING") });
      expect((error as Error).message).toBe(
        "Launch cmp-1 is still RUNNING after the 10000 ms of the wait for its result (timeoutMs); " +
          "Delta-QA keeps comparing it: https://app.delta-qa.example/comparisons/cmp-1",
      );
      expect(gate.received.map((request) => `${request.method} ${request.path}`)).toEqual([
        "POST /api/vision/v1/launches/cmp-1/close",
        "GET /api/vision/v1/launches/cmp-1",
        "GET /api/vision/v1/launches/cmp-1",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is bounded even when the server never answers a reading", async () => {
    gate = await startGate(
      routes({
        "POST /api/vision/v1/launches/cmp-1/close": () => ({ status: 202 }),
        "GET /api/vision/v1/launches/cmp-1": () => ({ status: 200, hang: true }),
      }),
    );
    const launch = openedWithoutRequest(connect(gate));
    const started = Date.now();

    const error = await launch.close({ timeoutMs: 100, pollIntervalMs: 5 }).catch((thrown: unknown) => thrown);

    expect(Date.now() - started).toBeLessThan(2_000);
    expect(error).toBeInstanceOf(LaunchResultTimeoutError);
    expect((error as Error).message).toBe("Launch cmp-1: Delta-QA did not answer the reading of its result within the 100 ms of the wait (timeoutMs)");
    expect((error as Error).cause).toBeDefined();
  });

  it("says a reading went unanswered, not that the launch is still RUNNING, when the server answers RUNNING then stops answering", async () => {
    let readings = 0;
    gate = await startGate(
      routes({
        "POST /api/vision/v1/launches/cmp-1/close": () => ({ status: 202 }),
        "GET /api/vision/v1/launches/cmp-1": () => (++readings === 1 ? { status: 200, body: result("RUNNING") } : { status: 200, hang: true }),
      }),
    );
    const launch = openedWithoutRequest(connect(gate));

    const error = await launch.close({ timeoutMs: 300, pollIntervalMs: 5 }).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(LaunchResultTimeoutError);
    expect(error).toMatchObject({ launchId: "cmp-1", timeoutMs: 300, lastResult: result("RUNNING"), unanswered: true });
    expect((error as Error).message).toBe(
      "Launch cmp-1: Delta-QA did not answer the reading of its result within the 300 ms of the wait (timeoutMs); " +
        "it last read RUNNING: https://app.delta-qa.example/comparisons/cmp-1",
    );
    expect((error as Error).cause).toBeDefined();
  });

  it("cuts a reading that does not answer at its own bound, then reads again", async () => {
    const answers: Answer[] = [{ status: 200, hang: true }, { status: 200, body: result("PASSED") }];
    gate = await startGate(
      routes({
        "POST /api/vision/v1/launches/cmp-1/close": () => ({ status: 202 }),
        "GET /api/vision/v1/launches/cmp-1": () => answers.shift() ?? { status: 599, text: "read once too often" },
      }),
    );
    const launch = openedWithoutRequest(connect(gate));

    const read = await launch.close({ ...FAST_READS, timeoutMs: 5_000, readTimeoutMs: 100 });

    expect(read).toEqual(result("PASSED"));
    expect(readings(gate)).toBe(2);
  });

  it.each<[string, Answer]>([
    ["an answer 5xx", { status: 503, text: "<html>Service unavailable</html>" }],
    ["a network error", { status: 0, drop: true }],
  ])("reads again after %s, and gives the result read then", async (_failure, failure) => {
    const answers: Answer[] = [failure, { status: 200, body: result("UNRESOLVED") }];
    gate = await startGate(
      routes({
        "POST /api/vision/v1/launches/cmp-1/close": () => ({ status: 202 }),
        "GET /api/vision/v1/launches/cmp-1": () => answers.shift() ?? { status: 599, text: "read once too often" },
      }),
    );
    const launch = openedWithoutRequest(connect(gate));

    await expect(launch.close(FAST_READS)).resolves.toEqual(result("UNRESOLVED"));
    expect(readings(gate)).toBe(2);
  });

  it("fails by naming the attempts, the last cause and the address once each attempt of a reading failed", async () => {
    gate = await startGate(
      routes({
        "POST /api/vision/v1/launches/cmp-1/close": () => ({ status: 202 }),
        "GET /api/vision/v1/launches/cmp-1": () => ({ status: 502, text: "<html>Bad gateway</html>" }),
      }),
    );
    const launch = openedWithoutRequest(connect(gate));

    const error = await launch.close(FAST_READS).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(LaunchResultUnreadableError);
    expect(error).toMatchObject({ launchId: "cmp-1", attempts: 5, url: `${gate.url}/api/vision/v1/launches/cmp-1` });
    expect((error as Error).message).toBe(
      `Launch cmp-1: the 5 attempts to read its result failed (GET ${gate.url}/api/vision/v1/launches/cmp-1); ` +
        "the last: Delta-QA refused GET /api/vision/v1/launches/cmp-1: HTTP 502 — <html>Bad gateway</html>",
    );
    expect((error as Error).cause).toBeInstanceOf(DeltaQaApiError);
    expect(readings(gate)).toBe(5);
  });

  it("does not read again after an answer 4xx: its refusal is thrown", async () => {
    gate = await startGate(
      routes({
        "POST /api/vision/v1/launches/cmp-1/close": () => ({ status: 202 }),
        "GET /api/vision/v1/launches/cmp-1": () => ({
          status: 404,
          body: { code: "LAUNCH_NOT_FOUND", message: "No such launch.", params: { launchId: "cmp-1" }, ticket: "#2.4.0-ef36" },
        }),
      }),
    );
    const launch = openedWithoutRequest(connect(gate));

    await expect(launch.close(FAST_READS)).rejects.toMatchObject({ name: "DeltaQaApiError", code: "LAUNCH_NOT_FOUND", ticket: "#2.4.0-ef36" });
    expect(readings(gate)).toBe(1);
  });

  it("bounds the attempts and their pauses by the whole wait", async () => {
    gate = await startGate(
      routes({
        "POST /api/vision/v1/launches/cmp-1/close": () => ({ status: 202 }),
        "GET /api/vision/v1/launches/cmp-1": () => ({ status: 503, text: "<html>Service unavailable</html>" }),
      }),
    );
    const launch = openedWithoutRequest(connect(gate));
    const started = Date.now();

    // The whole wait is long enough for one answered reading on a slow runner; the pause after it is longer
    // than what is left of the wait, which must cut it.
    const error = await launch.close({ ...FAST_READS, timeoutMs: 1_500, readRetryDelayMs: 10_000 }).catch((thrown: unknown) => thrown);

    expect(Date.now() - started).toBeLessThan(5_000);
    expect(error).toBeInstanceOf(LaunchResultTimeoutError);
    expect(error).toMatchObject({ launchId: "cmp-1", timeoutMs: 1_500, lastResult: undefined, unanswered: true });
    expect((error as Error).cause).toBeInstanceOf(DeltaQaApiError);
    expect(readings(gate)).toBe(1);
  });

  it("refuses a bound that is not a positive number of milliseconds", async () => {
    gate = await startGate(routes({}));
    const launch = openedWithoutRequest(connect(gate));

    await expect(launch.close({ timeoutMs: 0, pollIntervalMs: 5 })).rejects.toThrow(
      "The wait for the result of a launch needs a timeoutMs above 0 and a pollIntervalMs of 0 or more, got 0 and 5",
    );
    expect(gate.received).toEqual([]);
  });
});

describe("a refusal of the server", () => {
  it("throws an error that names its cause and repeats its ticket", async () => {
    gate = await startGate(
      routes({
        "POST /api/vision/v1/launches": () => ({
          status: 403,
          body: {
            code: "INSUFFICIENT_ROLE",
            message: "The caller's role in this workspace does not allow it.",
            params: { role: "GUEST", required: "MAINTAINER" },
            ticket: "#2.4.0-ab12cd",
          },
        }),
      }),
    );

    const error = await openLaunch(connect(gate), REQUEST).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(DeltaQaApiError);
    expect(error).toMatchObject({ status: 403, code: "INSUFFICIENT_ROLE", ticket: "#2.4.0-ab12cd", params: { role: "GUEST", required: "MAINTAINER" } });
    expect((error as Error).message).toBe(
      "Delta-QA refused POST /api/vision/v1/launches: HTTP 403 INSUFFICIENT_ROLE — The caller's role in this workspace does not allow it. " +
        '{"role":"GUEST","required":"MAINTAINER"} (ticket #2.4.0-ab12cd)',
    );
  });

  it("a launch the server already closed (LAUNCH_CLOSED, left without a check): its result is read, not refused", async () => {
    const reads = [result("RUNNING"), result("UNRESOLVED")];
    gate = await startGate(
      routes({
        "POST /api/vision/v1/launches/cmp-1/close": () => ({
          status: 409,
          body: { code: "LAUNCH_CLOSED", message: "The launch is closed.", params: { launchId: "cmp-1" }, ticket: "#2.4.0-ef34" },
        }),
        "GET /api/vision/v1/launches/cmp-1": () => ({ status: 200, body: reads.shift() }),
      }),
    );
    const launch = openedWithoutRequest(connect(gate));

    await expect(launch.close(FAST)).resolves.toEqual(result("UNRESOLVED"));
    expect(gate.received.map((request) => `${request.method} ${request.path}`)).toEqual([
      "POST /api/vision/v1/launches/cmp-1/close",
      "GET /api/vision/v1/launches/cmp-1",
      "GET /api/vision/v1/launches/cmp-1",
    ]);
  });

  it("another refusal of the close is thrown, with its ticket — no reading", async () => {
    gate = await startGate(
      routes({
        "POST /api/vision/v1/launches/cmp-1/close": () => ({
          status: 404,
          body: { code: "LAUNCH_NOT_FOUND", message: "No such launch.", params: { launchId: "cmp-1" }, ticket: "#2.4.0-ef35" },
        }),
      }),
    );
    const launch = openedWithoutRequest(connect(gate));

    await expect(launch.close(FAST)).rejects.toMatchObject({ code: "LAUNCH_NOT_FOUND", ticket: "#2.4.0-ef35" });
    expect(gate.received).toHaveLength(1);
  });

  it("an answer that is not an error of the API — a proxy's page — is shown as it came, with its status", async () => {
    gate = await startGate(routes({ "POST /api/vision/v1/launches": () => ({ status: 502, text: "<html>Bad gateway</html>" }) }));

    const error = await openLaunch(connect(gate), REQUEST).catch((thrown: unknown) => thrown);

    expect(error).toMatchObject({ status: 502, code: undefined, ticket: undefined });
    expect((error as Error).message).toBe("Delta-QA refused POST /api/vision/v1/launches: HTTP 502 — <html>Bad gateway</html>");
  });

  it("never carries the key, even when the server or a proxy echoes it", async () => {
    gate = await startGate(
      routes({
        "POST /api/vision/v1/launches": () => ({
          status: 401,
          body: { code: "API_KEY_INVALID", message: `Unknown key ${KEY}`, params: { header: `Bearer ${KEY}` }, ticket: "#2.4.0-k" },
        }),
        "POST /api/vision/v1/launches/cmp-1/close": () => ({ status: 400, text: `<pre>Authorization: Bearer ${KEY}</pre>` }),
      }),
    );
    const connected = connect(gate);

    const refusals = [
      await openLaunch(connected, REQUEST).catch((thrown: unknown) => thrown),
      await openedWithoutRequest(connected).close(FAST).catch((thrown: unknown) => thrown),
    ];

    for (const refusal of refusals) {
      expect(refusal).toBeInstanceOf(DeltaQaApiError);
      expect(inspect(refusal, { depth: 10 })).not.toContain(KEY);
      expect(JSON.stringify(refusal)).not.toContain(KEY);
    }
    expect((refusals[0] as Error).message).toContain("Unknown key [API key]");
    expect((refusals[1] as Error).message).toContain("Bearer [API key]");
  });
});

describe("the gate", () => {
  it("unreachable, fails by naming the address called, its cause kept", async () => {
    const local = await startGate(routes({}));
    await local.close();
    const unreachable = VisionGate.fromEnvironment({ DELTAQA_API_KEY: KEY, DELTAQA_SERVER_URL: local.url });

    const error = await openLaunch(unreachable, REQUEST).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(DeltaQaUnreachableError);
    expect((error as Error).message).toMatch(new RegExp(`^Delta-QA unreachable: POST ${local.url}/api/vision/v1/launches — `));
    expect((error as Error).cause).toBeDefined();
    expect(inspect(error, { depth: 10 })).not.toContain(KEY);
  });

  it("shows its server, never its key", async () => {
    gate = await startGate(routes({}));
    const connected = connect(gate);

    expect(inspect(connected, { depth: 10, showHidden: true })).not.toContain(KEY);
    expect(JSON.stringify(connected)).toBe(JSON.stringify({ serverUrl: gate.url }));
  });

  it("is not reached without a key: the open fails first, naming the variable to set", () => {
    expect(() => VisionGate.fromEnvironment({ DELTAQA_SERVER_URL: "http://127.0.0.1:1" })).toThrow(/set DELTAQA_API_KEY to an API key/);
  });
});

/** How many readings of the result the gate received. */
function readings(local: LocalGate): number {
  return local.received.filter((request) => request.method === "GET").length;
}

/** A launch cmp-1, already opened: the tests of the close need no open. */
function openedWithoutRequest(connected: VisionGate): OpenedLaunch {
  return new OpenedLaunch(connected, { launchId: "cmp-1", isNew: false });
}
