// A reminder link (`lydie:remind/…`): what its hover card says, and the time field its menu shows
// in place of Open and Edit.
import { formatDate, parseReminderHref, reminderHref, reminderLabel } from "@lydie/plugin-api";
import type { Editor } from "@lydie/plugin-api/editor";
import { Button, DateField } from "@lydie/plugin-api/ui";
import { useState } from "react";

import { currentHit, rangeOf } from "./actions.ts";
import type { LinkHit } from "./extension.ts";

const FIELD_FORMAT = "YYYY-MM-DD[T]HH:mm";

export function isReminderHref(href: string): boolean {
  return parseReminderHref(href) !== null;
}

// "in 3 days", "tomorrow", "2 hours ago".
export function fromNow(at: Date, now: Date, locale?: string): string {
  const minutes = Math.round((at.getTime() - now.getTime()) / 60_000);
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (Math.abs(minutes) < 60) return format.format(minutes, "minute");
  if (Math.abs(minutes) < 60 * 24) return format.format(Math.round(minutes / 60), "hour");
  return format.format(Math.round(minutes / (60 * 24)), "day");
}

export function ReminderPreview({ href }: { href: string }) {
  const at = new Date(parseReminderHref(href)!.at);
  const now = new Date();
  return (
    <div className="flex flex-col gap-1 px-3.5 py-3" data-testid="reminder-preview">
      <span className="text-[15px] leading-snug font-semibold text-gray-900">
        {at.toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" })}
      </span>
      <span className="text-[12.5px] text-gray-500">
        {at <= now ? "Reminder, due " : "Reminder "}
        {fromNow(at, now)}
      </span>
    </div>
  );
}

// Moves the reminder: the link's text and target both say the time. Who it is for stays.
export function setReminderTime(editor: Editor, hit: LinkHit, at: Date) {
  const live = currentHit(editor, hit);
  if (live?.kind !== "href") return;
  const who = parseReminderHref(live.href)?.for ?? null;
  editor
    .chain()
    .focus()
    .insertContentAt(rangeOf(live), {
      type: "text",
      text: reminderLabel(at),
      marks: [{ type: "link", attrs: { href: reminderHref(at, who) } }],
    })
    .run();
}

export function ReminderTime({ href, onSet }: { href: string; onSet: (at: Date) => void }) {
  const [value, setValue] = useState<string | null>(() =>
    formatDate(new Date(parseReminderHref(href)!.at), FIELD_FORMAT),
  );
  const at = value ? new Date(value) : null;
  const valid = at !== null && !Number.isNaN(at.getTime());
  return (
    <form
      className="flex items-center gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) onSet(at);
      }}
    >
      <DateField size="sm" withTime value={value} onChange={setValue} aria-label="Remind at" />
      <Button size="sm" variant="ghost" type="submit" isDisabled={!valid}>
        Set
      </Button>
    </form>
  );
}
