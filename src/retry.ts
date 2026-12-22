export type Attempt = { at: Date; error?: Error };

export type RetryResult<T> =
  | { ok: true; value: T; attempts: Attempt[] }
  | { ok: false; error: Error; attempts: Attempt[] };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Runs the task up to `tries` times. Waits between tries, not after the last.
// Never throws: the result says if it worked, and lists every try.
export async function withRetries<T>(
  task: (attempt: number) => Promise<T>,
  options: { tries: number; delayMs: number; wait?: (ms: number) => Promise<void> },
): Promise<RetryResult<T>> {
  const wait = options.wait ?? sleep;
  const attempts: Attempt[] = [];
  let lastError = new Error("no tries were made");
  for (let attempt = 1; attempt <= options.tries; attempt++) {
    const at = new Date();
    try {
      const value = await task(attempt);
      attempts.push({ at });
      return { ok: true, value, attempts };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      attempts.push({ at, error: lastError });
      if (attempt < options.tries) await wait(options.delayMs);
    }
  }
  return { ok: false, error: lastError, attempts };
}
