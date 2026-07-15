/**
 * Polls `predicate` until it resolves truthy or `timeoutMs` elapses. Needed
 * anywhere a spec drives real BullMQ processors (real Redis, real workers)
 * asynchronously — e.g. "the payment callback returned 200, now wait for the
 * queue to actually flip the reservation to confirmed" — rather than
 * assuming synchronous completion or hand-rolling a bespoke sleep loop per
 * spec. Bounded and descriptive on failure: it never hangs a suite forever.
 */
export async function waitFor(
  predicate: () => Promise<boolean> | boolean,
  options: { timeoutMs?: number; intervalMs?: number; message?: string } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 5_000;
  const intervalMs = options.intervalMs ?? 50;
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    if (await predicate()) return;
    if (Date.now() >= deadline) {
      throw new Error(
        options.message ??
          `waitFor: condition not met within ${timeoutMs}ms`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
