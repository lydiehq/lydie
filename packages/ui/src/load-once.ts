// Loads something the first time it is asked for and keeps it. A load that failed (offline before the
// chunk was cached, a deploy in between) is tried again the next time.
export function loadOnce<T>(load: () => Promise<T>): () => Promise<T> {
  let loading: Promise<T> | null = null;
  return () => {
    if (!loading) {
      const started = load();
      started.catch(() => {
        if (loading === started) loading = null;
      });
      loading = started;
    }
    return loading;
  };
}
