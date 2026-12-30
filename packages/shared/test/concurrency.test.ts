import { describe, expect, it } from "vitest";
import { mapWithConcurrency } from "../src/concurrency.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("mapWithConcurrency", () => {
  it("never runs more than `limit` at once and keeps input order", async () => {
    let running = 0;
    let peak = 0;
    const results = await mapWithConcurrency([30, 10, 20, 5, 15, 25, 1], 3, async (ms, i) => {
      peak = Math.max(peak, ++running);
      await sleep(ms);
      running--;
      return i;
    });
    expect(peak).toBe(3);
    expect(results.map((r) => (r.status === "fulfilled" ? r.value : -1))).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("records failures without stopping the rest, and reports progress", async () => {
    const progress: number[] = [];
    const results = await mapWithConcurrency(
      [1, 2, 3],
      2,
      async (n) => {
        if (n === 2) throw new Error("boom");
        return n;
      },
      (done) => progress.push(done),
    );
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
    expect(progress).toEqual([1, 2, 3]);
  });

  it("handles an empty list and rejects a bad limit", async () => {
    expect(await mapWithConcurrency([], 5, async () => 1)).toEqual([]);
    await expect(mapWithConcurrency([1], 0, async () => 1)).rejects.toThrow("positive integer");
  });
});
