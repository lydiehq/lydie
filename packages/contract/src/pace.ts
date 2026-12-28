// A `pause` for long work on a thread that others wait for, to await as often as is convenient: it lets
// them go first once the work has held the thread for `ms`, and otherwise costs next to nothing.
export function createPace(ms = 8): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < ms) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
    since = performance.now();
  };
}
