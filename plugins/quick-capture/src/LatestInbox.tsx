import { useQuery } from "@lydie/plugin-api";

import { latestLines } from "./capture.ts";

type Props = { inboxId: string; onOpen: () => void };

// The last few things added to the inbox, under an empty box: what was captured is seen again
// where the next thing is captured.
export function LatestInbox({ inboxId, onOpen }: Props) {
  const markdown = useQuery("doc.get", { id: inboxId, includeBody: true }).data[0]?.body?.markdown;
  const lines = latestLines(markdown ?? "", 3);
  if (lines.length === 0) return null;
  return (
    <section
      aria-label="Latest in the inbox"
      className="flex flex-col border-t border-gray-950/6 pt-2"
    >
      <h2 className="px-1 pb-1 text-xs font-medium text-gray-500">Latest in the inbox</h2>
      <ul className="flex flex-col">
        {lines.map((line, i) => (
          <li key={`${i}:${line.time}:${line.text}`}>
            <button
              type="button"
              onClick={onOpen}
              className="flex w-full items-baseline gap-2 rounded-md px-1 py-1 text-left text-sm hover:bg-gray-950/4"
            >
              {line.time && <span className="shrink-0 text-xs text-gray-500">{line.time}</span>}
              <span className="truncate text-gray-800">{line.text}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
