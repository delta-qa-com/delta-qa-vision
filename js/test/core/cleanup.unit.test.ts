import { describe, expect, it } from "vitest";
import { mapBounded, MAX_PARALLEL_READS } from "../../src/core/bounded.js";
import { withCleanup, type WithSuppressed } from "../../src/core/cleanup.js";

describe("a cleanup, on every path", () => {
  it("runs every cleanup after the work, in order, and gives the work's value", async () => {
    const ran: string[] = [];

    const value = await withCleanup(
      async () => "taken",
      async () => {
        ran.push("first");
      },
      async () => {
        ran.push("second");
      },
    );

    expect(value).toBe("taken");
    expect(ran).toEqual(["first", "second"]);
  });

  it("throws the work's failure, each failure of a cleanup attached to it — the next cleanups still run", async () => {
    const work = new Error("the work failed");
    const cleanup = new Error("the cleanup failed");
    const ran: string[] = [];

    const failure = await withCleanup(
      async () => {
        throw work;
      },
      async () => {
        throw cleanup;
      },
      async () => {
        ran.push("after");
      },
    ).catch((error: unknown) => error);

    expect(failure).toBe(work);
    expect((failure as WithSuppressed).suppressed).toEqual([cleanup]);
    expect(ran).toEqual(["after"]);
  });

  it("throws the failure of a cleanup when the work succeeded — an AggregateError when several failed", async () => {
    const one = new Error("one");
    const two = new Error("two");

    await expect(withCleanup(async () => 1, async () => Promise.reject(one))).rejects.toBe(one);
    const several = await withCleanup(
      async () => 1,
      async () => Promise.reject(one),
      async () => Promise.reject(two),
    ).catch((error: unknown) => error);
    expect(several).toBeInstanceOf(AggregateError);
    expect((several as AggregateError).errors).toEqual([one, two]);
  });
});

describe("reads in parallel, bounded", () => {
  /** A read that waits for the next turn of the event loop, counting how many run at once. */
  function counting() {
    const state = { running: 0, most: 0, events: [] as string[] };
    const read = async (item: number, fails?: (item: number) => boolean): Promise<number> => {
      state.events.push(`start ${item}`);
      state.running++;
      state.most = Math.max(state.most, state.running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      state.running--;
      if (fails?.(item) === true) {
        state.events.push(`fail ${item}`);
        throw new Error(`read ${item} failed`);
      }
      state.events.push(`end ${item}`);
      return item * 10;
    };
    return { state, read };
  }

  it(`runs at most ${MAX_PARALLEL_READS} reads at once, the values in the order of the items`, async () => {
    const { state, read } = counting();
    const items = Array.from({ length: 30 }, (_, index) => index);

    const values = await mapBounded(items, MAX_PARALLEL_READS, (item) => read(item));

    expect(values).toEqual(items.map((item) => item * 10));
    expect(state.most).toBe(MAX_PARALLEL_READS);
  });

  it("starts no read after a failure, and lets every running read settle before it throws the first failure", async () => {
    const { state, read } = counting();
    const items = Array.from({ length: 30 }, (_, index) => index);

    const failure = await mapBounded(items, MAX_PARALLEL_READS, (item) => read(item, (one) => one === 2 || one === 5)).catch((error: unknown) => error);

    expect((failure as Error).message).toBe("read 2 failed");
    expect((failure as WithSuppressed).suppressed).toEqual([new Error("read 5 failed")]);
    expect(state.running).toBe(0);
    const afterFailure = state.events.slice(state.events.indexOf("fail 2"));
    expect(afterFailure.filter((event) => event.startsWith("start"))).toEqual([]);
    const started = state.events.filter((event) => event.startsWith("start")).length;
    expect(state.events.filter((event) => !event.startsWith("start")).length).toBe(started);
    expect(started).toBeLessThan(items.length);
  });
});
