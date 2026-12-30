// Waits for `work`, but no longer than `ms`: rejects then, and leaves the work to itself.
export async function inTime<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took more than ${ms / 1000} s`)), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

// Every piece of work done, failed or out of time. Resolves with why, for each that was not done.
export async function allInTime(
  work: Record<string, Promise<unknown>>,
  ms: number,
): Promise<unknown[]> {
  const results = await Promise.allSettled(
    Object.entries(work).map(([what, promise]) => inTime(promise, ms, what)),
  );
  return results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
}
