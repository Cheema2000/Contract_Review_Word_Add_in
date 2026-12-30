/**
 * Runs `fn` over `items` with at most `limit` calls in flight, like p-limit.
 * Results keep the order of `items`; a failure doesn't stop the others.
 * `onSettled` fires after each item finishes, for progress counters.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  onSettled?: (finished: number, total: number) => void,
): Promise<PromiseSettledResult<R>[]> {
  if (!Number.isInteger(limit) || limit < 1) throw new Error("limit must be a positive integer");
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  let finished = 0;

  // Start `limit` workers; each takes the next unclaimed item until none are left.
  // JavaScript is single-threaded, so `next++` can't be claimed twice.
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = { status: "fulfilled", value: await fn(items[i]!, i) };
      } catch (reason) {
        results[i] = { status: "rejected", reason };
      }
      onSettled?.(++finished, items.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
