import type { Observable, SyncStatus } from "@lydie/sync";

// Says when the server turned down what was changed here, maybe long after, with how many there are now.
// Not those from before: the account's screen lists them.
export function onRefusal(
  status: Observable<Pick<SyncStatus, "rejected">>,
  listener: (count: number) => void,
): () => void {
  let before = status.get().rejected;
  return status.subscribe(({ rejected }) => {
    const isMore = rejected > before;
    before = rejected;
    if (isMore) listener(rejected);
  });
}
