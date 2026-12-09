import { inspect } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { sendCheck, type TakenPage } from "../../src/core/check.js";
import type { SendCheckRequest } from "../../src/core/contract.js";
import { DeltaQaApiError, DeltaQaUnreachableError } from "../../src/core/errors.js";
import { VisionGate } from "../../src/core/gate.js";
import { routes, startGate, type LocalGate } from "../gate-server.js";

const KEY = "dqa_s3cr3t-key"; // gitleaks:allow — a fake key the tests prove never shown

const CHECK: SendCheckRequest = {
  appName: "Shop",
  testKey: "checkout",
  testName: "Checkout",
  environment: { browser: "CHROMIUM", width: 1280, height: 720, language: "fr-FR", timezone: "Europe/Paris", colorScheme: "LIGHT" },
  commit: "a1b2c3d",
  tag: "v2.3",
  branch: "feature/cart",
  name: "Cart",
  url: "https://shop.example/cart",
  html: "<html></html>",
  engineStyles: "",
  resources: [],
};

const SENT = { checkId: "chk-1", isNew: false, comparedTo: { from: "BRANCH", branch: "main" }, comparisonUrl: "https://app.delta-qa.example/comparisons/chk-1" };

let gate: LocalGate | undefined;

afterEach(async () => {
  await gate?.close();
  gate = undefined;
});

/** A gate reached through the environment, as a test of a CI reaches it. */
function connect(local: LocalGate): VisionGate {
  return VisionGate.fromEnvironment({ DELTAQA_API_KEY: KEY, DELTAQA_SERVER_URL: local.url });
}

describe("a check, sent alone", () => {
  it("is one POST /checks, its box and its page in the body, with the key alone — no workspace", async () => {
    gate = await startGate(routes({ "POST /api/vision/v1/checks": () => ({ status: 201, body: SENT }) }));

    const sent = await connect(gate).sendCheck(CHECK);

    expect(sent).toEqual(SENT);
    expect(gate.received).toHaveLength(1);
    expect(gate.received[0]?.body).toEqual(CHECK);
    expect(gate.received[0]?.headers).toMatchObject({ authorization: `Bearer ${KEY}`, "content-type": "application/json" });
  });

  it("reaches a server under a path, its address given with a trailing slash", async () => {
    gate = await startGate(routes({ "POST /delta/api/vision/v1/checks": () => ({ status: 201, body: SENT }) }));

    const local = VisionGate.fromEnvironment({ DELTAQA_API_KEY: KEY, DELTAQA_SERVER_URL: `${gate.url}/delta/` });

    await expect(local.sendCheck(CHECK)).resolves.toEqual(SENT);
  });
});

describe("the name of a check, in the core", () => {
  it("is required: a check without one is refused before anything is sent", async () => {
    gate = await startGate(routes({}));
    const { name: _name, url, html, engineStyles, resources: _resources, ...box } = CHECK;
    const taken: TakenPage = { snapshot: { url, title: "", html, engineStyles, unreadableCanvases: [] }, read: { resources: [], unreachable: [] } };

    await expect(sendCheck(connect(gate), box, taken, "")).rejects.toThrow(
      new TypeError("A check needs its name, a text that is not empty: the name alone pairs it with its reference"),
    );
    expect(gate.received).toEqual([]);
  });
});

describe("a commit, read", () => {
  it("is GET /commits/{commit}, each segment encoded, its slashes kept", async () => {
    const detail = { commit: "release/2.3 rc", tags: [], firstScanAt: "2026-01-01T00:00:00Z", status: "PASSED", checks: [], notRendered: [] };
    gate = await startGate(routes({ "GET /api/vision/v1/commits/release/2.3%20rc": () => ({ status: 200, body: detail }) }));

    await expect(connect(gate).readCommit("release/2.3 rc")).resolves.toEqual(detail);
  });
});

describe("a refusal of the server", () => {
  it("throws an error that names its cause and repeats its ticket", async () => {
    gate = await startGate(
      routes({
        "POST /api/vision/v1/checks": () => ({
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

    const error = await connect(gate).sendCheck(CHECK).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(DeltaQaApiError);
    expect(error).toMatchObject({ status: 403, code: "INSUFFICIENT_ROLE", ticket: "#2.4.0-ab12cd", params: { role: "GUEST", required: "MAINTAINER" } });
    expect((error as Error).message).toBe(
      "Delta-QA refused POST /api/vision/v1/checks: HTTP 403 INSUFFICIENT_ROLE — The caller's role in this workspace does not allow it. " +
        '{"role":"GUEST","required":"MAINTAINER"} (ticket #2.4.0-ab12cd)',
    );
  });

  it("an answer that is not an error of the API — a proxy's page — is shown as it came, with its status", async () => {
    gate = await startGate(routes({ "POST /api/vision/v1/checks": () => ({ status: 502, text: "<html>Bad gateway</html>" }) }));

    const error = await connect(gate).sendCheck(CHECK).catch((thrown: unknown) => thrown);

    expect(error).toMatchObject({ status: 502, code: undefined, ticket: undefined });
    expect((error as Error).message).toBe("Delta-QA refused POST /api/vision/v1/checks: HTTP 502 — <html>Bad gateway</html>");
  });

  it("never carries the key, even when the server or a proxy echoes it", async () => {
    gate = await startGate(
      routes({
        "POST /api/vision/v1/checks": () => ({
          status: 401,
          body: { code: "API_KEY_INVALID", message: `Unknown key ${KEY}`, params: { header: `Bearer ${KEY}` }, ticket: "#2.4.0-k" },
        }),
        "GET /api/vision/v1/commits/a1b2c3d": () => ({ status: 400, text: `<pre>Authorization: Bearer ${KEY}</pre>` }),
      }),
    );
    const connected = connect(gate);

    const refusals = [
      await connected.sendCheck(CHECK).catch((thrown: unknown) => thrown),
      await connected.readCommit("a1b2c3d").catch((thrown: unknown) => thrown),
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

    const error = await unreachable.sendCheck(CHECK).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(DeltaQaUnreachableError);
    expect((error as Error).message).toMatch(new RegExp(`^Delta-QA unreachable: POST ${local.url}/api/vision/v1/checks — `));
    expect((error as Error).cause).toBeDefined();
    expect(inspect(error, { depth: 10 })).not.toContain(KEY);
  });

  it("shows its server, never its key", async () => {
    gate = await startGate(routes({}));
    const connected = connect(gate);

    expect(inspect(connected, { depth: 10, showHidden: true })).not.toContain(KEY);
    expect(JSON.stringify(connected)).toBe(JSON.stringify({ serverUrl: gate.url }));
  });

  it("is not reached without a key: it fails first, naming the variable to set", () => {
    expect(() => VisionGate.fromEnvironment({ DELTAQA_SERVER_URL: "http://127.0.0.1:1" })).toThrow(/set DELTAQA_API_KEY to an API key/);
  });
});
