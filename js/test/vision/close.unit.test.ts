import { describe, expect, it } from "vitest";
import type { WithSuppressed } from "../../src/core/cleanup.js";
import type { PageDriver } from "../../src/core/driver.js";
import type { SizedLaunches } from "../../src/core/sizes.js";
import { VisionTest } from "../../src/vision/vision-test.js";

/** A Vision test whose launches fail to close with `closing`, its adapter's release failing with `releasing`. */
function visionTest(closing: Error, releasing?: Error) {
  const released: string[] = [];
  const launches = { close: () => Promise.reject(closing) } as unknown as SizedLaunches;
  const test = new VisionTest({} as PageDriver, { is: (_: unknown): _ is never => false, named: "nothing" }, "Cart", "9f8e7d6", launches, async () => {
    released.push("released");
    if (releasing !== undefined) {
      throw releasing;
    }
  });
  return { test, released };
}

describe("the close of a Vision test", () => {
  it("lets the adapter's connection go when the close fails, and throws the close's failure", async () => {
    const closing = new Error("Delta-QA refused the close");
    const { test, released } = visionTest(closing);

    await expect(test.close()).rejects.toBe(closing);

    expect(released).toEqual(["released"]);
  });

  it("a release that fails too is attached to the close's failure, never masks it", async () => {
    const closing = new Error("Delta-QA refused the close");
    const releasing = new Error("the connection was already closed");
    const { test } = visionTest(closing, releasing);

    const failure = await test.close().catch((error: unknown) => error);

    expect(failure).toBe(closing);
    expect((failure as WithSuppressed).suppressed).toEqual([releasing]);
  });
});
