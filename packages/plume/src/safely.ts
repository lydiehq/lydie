// Yjs calls what listens to a page in the middle of a change to it. An error from there loses the rest of the
// change, and one from what is called before it leaves the change open for good: nothing is sent from then on.
// Whatever runs there runs in this, and does without what it could not do.
export function safely<T>(what: string, run: () => T): T | undefined {
  try {
    return run();
  } catch (error) {
    // The host's JavaScriptCore may have no console.
    const { console } = globalThis as { console?: { error(...said: unknown[]): void } };
    console?.error(`plume: ${what}`, error);
    return undefined;
  }
}
