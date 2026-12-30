// Runs `run` for each item, in order, at most `count` at a time. After one throws nothing new starts; it is
// thrown once those under way have ended.
export async function sideBySide<T>(
  items: readonly T[],
  count: number,
  run: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  let failure: { error: unknown } | null = null;
  const lane = async () => {
    while (next < items.length && !failure) {
      const index = next++;
      try {
        await run(items[index]!, index);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(count, items.length) }, lane));
  if (failure) throw (failure as { error: unknown }).error;
}
