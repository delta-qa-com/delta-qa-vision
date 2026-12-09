import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WithSuppressed } from "../../src/core/cleanup.js";
import type { PageAccess } from "../../src/vision/vision-test.js";

/*
 * A TestCafe test reaches its Chrome for the open and for each check, and lets it go after each: nothing
 * stays connected between two checks, a test never closing. A fake connection and a fake open provoke
 * each path without a browser.
 */
const run = vi.hoisted(() => ({
  connections: 0,
  disconnected: 0,
  disconnectFails: undefined as Error | undefined,
  access: undefined as PageAccess | undefined,
}));

vi.mock("../../src/adapters/testcafe/driver.js", () => ({
  connectTestCafe: async () => {
    run.connections++;
    return {
      driver: { connection: run.connections },
      disconnect: async () => {
        run.disconnected++;
        if (run.disconnectFails !== undefined) {
          throw run.disconnectFails;
        }
      },
    };
  },
}));

vi.mock("../../src/vision/vision-test.js", () => ({
  openOn: async (access: PageAccess) => {
    run.access = access;
    return {};
  },
}));

const { open } = await import("../../src/testcafe.js");

beforeEach(() => {
  run.connections = 0;
  run.disconnected = 0;
  run.disconnectFails = undefined;
  run.access = undefined;
});

/** The access the TestCafe adapter gives its Vision test. */
async function access(): Promise<PageAccess> {
  await open({} as Parameters<typeof open>[0], {} as Parameters<typeof open>[1]);
  return run.access as PageAccess;
}

describe("the connection of the TestCafe adapter to its Chrome", () => {
  it("is made for each piece of work, and let go after it", async () => {
    const reach = await access();

    const first = await reach(async (driver) => driver);
    const second = await reach(async (driver) => driver);

    expect([first, second]).toEqual([{ connection: 1 }, { connection: 2 }]);
    expect(run.disconnected).toBe(2);
  });

  it("is let go when the work fails, the work's failure thrown", async () => {
    const reach = await access();
    const failure = new Error("the zone designates no element");

    await expect(reach(() => Promise.reject(failure))).rejects.toBe(failure);
    expect(run.disconnected).toBe(1);
  });

  it("a failure to let go after a failed work is attached to it, never masks it", async () => {
    const reach = await access();
    const failure = new Error("the zone designates no element");
    run.disconnectFails = new Error("the socket was already closed");

    const thrown = await reach(() => Promise.reject(failure)).catch((error: unknown) => error);

    expect(thrown).toBe(failure);
    expect((thrown as WithSuppressed).suppressed).toEqual([run.disconnectFails]);
  });
});
