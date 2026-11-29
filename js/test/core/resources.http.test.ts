import { afterEach, describe, expect, it } from "vitest";
import { MAX_RESOURCE_BYTES } from "../../src/core/contract.js";
import { DeltaQaApiError, ResourceTooLargeError } from "../../src/core/errors.js";
import { VisionGate } from "../../src/core/gate.js";
import { sendMissingResources, sha256Hex, type ReadResource } from "../../src/core/resources.js";
import { routes, startGate, type LocalGate } from "../gate-server.js";

const KEY = "dqa_s3cr3t-key"; // gitleaks:allow — a fake key the tests prove never shown

function resource(url: string, bytes: Buffer, contentType = "image/png"): ReadResource {
  return { url, status: 200, contentType, bytes, sha256: sha256Hex(bytes) };
}

let gate: LocalGate | undefined;

afterEach(async () => {
  await gate?.close();
  gate = undefined;
});

function connect(local: LocalGate): VisionGate {
  return VisionGate.fromEnvironment({ DELTAQA_API_KEY: KEY, DELTAQA_SERVER_URL: local.url });
}

describe("sending the resources of a check", () => {
  it("a page that cites no resource declares nothing", async () => {
    gate = await startGate(routes({}));

    expect(await sendMissingResources(connect(gate), [])).toBe(0);
    expect(gate.received).toEqual([]);
  });

  it("two addresses of the same bytes are declared and sent once, as their type", async () => {
    const logo = Buffer.from("logo");
    gate = await startGate(
      routes({
        "POST /api/vision/v1/resources/missing": (request) => ({ status: 200, body: request.body }),
        [`PUT /api/vision/v1/resources/${sha256Hex(logo)}`]: () => ({ status: 201 }),
      }),
    );

    const sent = await sendMissingResources(connect(gate), [resource("https://shop.test/a.png", logo), resource("https://shop.test/b.png", logo)]);

    expect(sent).toBe(1);
    expect(gate.received[0]?.body).toEqual({ sha256: [sha256Hex(logo)] });
    expect(gate.received[1]).toMatchObject({ bytes: logo, headers: { "content-type": "image/png", authorization: `Bearer ${KEY}` } });
  });

  it("a resource larger than Delta-QA admits fails before anything is sent, naming it", async () => {
    gate = await startGate(routes({}));
    const huge = resource("https://shop.test/huge.png", Buffer.alloc(MAX_RESOURCE_BYTES + 1));

    const failure = await sendMissingResources(connect(gate), [resource("https://shop.test/a.png", Buffer.from("a")), huge]).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ResourceTooLargeError);
    expect(failure).toMatchObject({ url: "https://shop.test/huge.png", bytes: MAX_RESOURCE_BYTES + 1, maxBytes: MAX_RESOURCE_BYTES });
    expect(gate.received).toEqual([]);
  });

  it("a resource of exactly the size admitted is sent", async () => {
    const full = resource("https://shop.test/full.png", Buffer.alloc(MAX_RESOURCE_BYTES, 1));
    gate = await startGate(
      routes({
        "POST /api/vision/v1/resources/missing": (request) => ({ status: 200, body: request.body }),
        [`PUT /api/vision/v1/resources/${full.sha256}`]: () => ({ status: 201 }),
      }),
    );

    expect(await sendMissingResources(connect(gate), [full])).toBe(1);
    expect(gate.received[1]?.bytes.length).toBe(MAX_RESOURCE_BYTES);
  });

  it("a resource Delta-QA refuses names its address, its code and its ticket — never the key", async () => {
    const logo = resource("https://shop.test/logo.png", Buffer.from("logo"));
    gate = await startGate(
      routes({
        "POST /api/vision/v1/resources/missing": (request) => ({ status: 200, body: request.body }),
        [`PUT /api/vision/v1/resources/${logo.sha256}`]: () => ({
          status: 400,
          body: { code: "RESOURCE_HASH_MISMATCH", message: `The bytes do not hash to the address (key ${KEY})`, params: {}, ticket: "t-42" },
        }),
      }),
    );

    const failure = await sendMissingResources(connect(gate), [logo]).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(DeltaQaApiError);
    expect(failure).toMatchObject({ code: "RESOURCE_HASH_MISMATCH", ticket: "t-42" });
    expect((failure as Error).message).toContain("(the resource https://shop.test/logo.png)");
    expect((failure as Error).message).not.toContain(KEY);
  });

  it("a missing hash the SDK did not declare fails loud", async () => {
    gate = await startGate(routes({ "POST /api/vision/v1/resources/missing": () => ({ status: 200, body: { sha256: ["f".repeat(64)] } }) }));

    await expect(sendMissingResources(connect(gate), [resource("https://shop.test/a.png", Buffer.from("a"))])).rejects.toThrow(
      `Delta-QA answered a missing hash the SDK did not declare: ${"f".repeat(64)}`,
    );
  });
});
