import { useApp } from "@lydie/plugin-api";
import {
  Button,
  Dialog,
  LinkButton,
  Popover,
  QuestionRegular,
  Refresh2Regular,
} from "@lydie/plugin-api/ui";
import { useRef, useState, useSyncExternalStore } from "react";

import { changelogEntries } from "./entries/index.ts";
import { formatDate } from "./Text.tsx";
import type { OfferStore, UpdateOffer } from "./update-offer.ts";
import { useUnseen } from "./use-seen.ts";

const LATEST = 3;

const noOffer = { subscribe: () => () => {}, get: () => null };

export function changelogButton(offers: OfferStore | null) {
  return function BoundChangelogButton() {
    return <ChangelogButton offers={offers ?? noOffer} />;
  };
}

type Props = { offers: Pick<OfferStore, "subscribe" | "get"> };

// The sidebar footer's "?": the latest changes on a short timeline, with a dot until they are seen.
// With a new version to install it is a pill that says so, and the popover starts with the offer.
function ChangelogButton({ offers }: Props) {
  const app = useApp();
  const [unseen, markSeen] = useUnseen();
  const offer = useSyncExternalStore(offers.subscribe, offers.get);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const latest = changelogEntries.slice(0, LATEST);
  if (latest.length === 0) return null;

  const go = (path: string) => {
    setOpen(false);
    app.open(path, { mode: "tab" });
  };

  const openPopover = () => {
    setOpen(true);
    markSeen();
  };

  return (
    <>
      {offer ? (
        <Button
          ref={trigger}
          variant="secondary"
          size="xs"
          className="text-gray-700"
          data-testid="changelog-button"
          data-update={offer.kind}
          onPress={openPopover}
        >
          {offer.kind === "restart" ? (
            <Refresh2Regular data-icon="inline-start" />
          ) : (
            <QuestionRegular data-icon="inline-start" />
          )}
          {offer.kind === "restart" ? "Restart to update" : "Update available"}
        </Button>
      ) : (
        <Button
          ref={trigger}
          variant="ghost"
          size="icon-xs"
          aria-label={unseen ? "What's new (new changes)" : "What's new"}
          tooltipOptions={{ placement: "top", offset: 8 }}
          data-testid="changelog-button"
          data-unseen={unseen || undefined}
          onPress={openPopover}
          className="relative text-gray-500 hover:text-gray-700"
        >
          <QuestionRegular className="size-4" />
          {unseen && (
            <span
              aria-hidden
              className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-blue-500 ring-2 ring-canvas"
            />
          )}
        </Button>
      )}
      <Popover
        triggerRef={trigger}
        isOpen={open}
        onOpenChange={setOpen}
        placement="top start"
        className="w-80"
      >
        <Dialog aria-label="What's new" className="outline-none" data-testid="changelog-popover">
          {offer && <UpdateRow offer={offer} onRestart={() => app.updater?.restartToUpdate()} />}
          <p className="px-4 pt-3 pb-1 text-sm font-medium text-gray-900">What's new</p>
          <ol className="relative px-2">
            {latest.length > 1 && (
              <span
                aria-hidden
                className="absolute top-5 bottom-5 left-[19px] w-px bg-gray-950/8"
              />
            )}
            {latest.map((entry) => (
              <li key={entry.id}>
                <button
                  type="button"
                  onClick={() => go(`/changelog/${entry.id}`)}
                  className="relative flex w-full flex-col gap-0.5 rounded-md py-2 pr-2 pl-7 text-left outline-none hover:bg-gray-950/3 focus-visible:bg-gray-950/3"
                >
                  <span
                    aria-hidden
                    className="absolute top-[13px] left-[9px] size-[7px] rounded-full bg-gray-400 ring-4 ring-elevated"
                  />
                  <span className="text-xs text-gray-500">{formatDate(entry.date, "short")}</span>
                  <span className="text-sm font-medium text-gray-900">{entry.title}</span>
                  <span className="line-clamp-2 text-xs/relaxed text-gray-600">
                    {entry.summary}
                  </span>
                </button>
              </li>
            ))}
          </ol>
          <div className="mt-1 border-t border-gray-950/5 p-1">
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-start"
              onPress={() => go("/changelog")}
            >
              See all changes
            </Button>
          </div>
        </Dialog>
      </Popover>
    </>
  );
}

function UpdateRow({ offer, onRestart }: { offer: UpdateOffer; onRestart: () => void }) {
  const ready = offer.kind === "restart";
  return (
    <div
      className="flex items-center gap-3 border-b border-gray-950/5 py-2.5 pr-3 pl-4"
      data-testid="changelog-update"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium text-gray-900">
          Lydie {offer.version} is {ready ? "ready" : "available"}
        </span>
        <span className="text-xs text-gray-600">
          {ready ? "Restart to install it." : "Download it to update."}
        </span>
      </div>
      {ready ? (
        <Button size="xs" onPress={onRestart}>
          Restart
        </Button>
      ) : (
        <LinkButton size="xs" href={offer.releaseUrl} target="_blank" rel="noreferrer">
          Download
        </LinkButton>
      )}
    </div>
  );
}
