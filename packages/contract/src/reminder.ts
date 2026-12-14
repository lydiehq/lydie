import { z } from "zod";

import { Timestamp, Uuid, WorkspaceId } from "./entities.ts";

// A reminder is written in the text as a link, `[Fri 20 Dec 2026, 09:00](lydie:remind/2026-12-20T09:00+01:00)`,
// so it lives in the file and reads as a date anywhere. `?for=<userId>` names who it is for in a
// shared workspace; people mentioned in the same block (`lydie:user/<id>`) are reminded too.
export const REMIND_SCHEME = "lydie:remind/";
const PERSON_SCHEME = "lydie:user/";

const WHEN = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}(?::\d{2})?)(Z|[+-]\d{2}:\d{2})?)?$/;

// The hour a reminder with only a day fires.
export const REMINDER_DEFAULT_TIME = "09:00";

export const REMINDER_TEXT_MAX = 280;

// One row per reminder and person: what the text says, plus whether that person has dismissed it.
export const Reminder = z
  .object({
    id: Uuid,
    workspaceId: WorkspaceId,
    documentId: Uuid,
    at: Timestamp,
    ref: z.string().describe("The link target as written in the document."),
    text: z.string().describe("The text of the block the reminder is in."),
    blockId: z.string().nullable().describe("The block's ^id, when it has one."),
    dismissedAt: Timestamp.nullable(),
    createdAt: Timestamp,
  })
  .meta({ id: "Reminder" });
export type Reminder = z.infer<typeof Reminder>;

export type ReminderRef = {
  // UTC, as `Date#toISOString()`.
  at: string;
  for: string | null;
};

// A time without an offset is read in the zone of whoever indexes it: the device for a folder, UTC
// on the hosted service. The app always writes the offset.
export function parseReminderHref(href: string): ReminderRef | null {
  if (!href.startsWith(REMIND_SCHEME)) return null;
  const [when = "", query = ""] = href.slice(REMIND_SCHEME.length).split("?", 2);
  const m = WHEN.exec(when);
  if (!m) return null;
  const date = new Date(`${m[1]}T${m[2] ?? REMINDER_DEFAULT_TIME}${m[3] ?? ""}`);
  if (Number.isNaN(date.getTime())) return null;
  const who = new URLSearchParams(query).get("for");
  return { at: date.toISOString(), for: who || null };
}

const pad = (n: number) => String(n).padStart(2, "0");

// The instant as this device's wall time with its offset on that day.
export function reminderHref(at: Date, forUser?: string | null): string {
  const offset = -at.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  const zone = `${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
  const day = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const who = forUser ? `?for=${encodeURIComponent(forUser)}` : "";
  return `${REMIND_SCHEME}${day}T${time}${zone}${who}`;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// The link's text. The same in every locale: it is saved in the file.
export function reminderLabel(at: Date): string {
  const day = `${DAYS[at.getDay()]} ${at.getDate()} ${MONTHS[at.getMonth()]} ${at.getFullYear()}`;
  return `${day}, ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

// A reminder found in a body.
export type ReminderMention = {
  at: string;
  ref: string;
  text: string;
  blockId: string | null;
  // Who the text names: the link's `for`, then the people mentioned in its block. Empty: whoever
  // the backend takes as the writer.
  recipients: string[];
};

export type ReminderLink = {
  target: string;
  // The link's text.
  alias: string | null;
  // Which block it is in; links of one block share it.
  block: number;
};

// The reminders among a body's links. `block` gives a block's plain text and `^id`.
export function remindersIn(
  links: readonly ReminderLink[],
  block: (index: number) => { text: string; id: string | null } | null,
): ReminderMention[] {
  const out: ReminderMention[] = [];
  for (const link of links) {
    const ref = link.target.trim();
    const parsed = parseReminderHref(ref);
    if (!parsed) continue;
    const recipients = parsed.for ? [parsed.for] : [];
    for (const other of links) {
      const target = other.target.trim();
      if (other.block !== link.block || !target.startsWith(PERSON_SCHEME)) continue;
      const id = safeDecode(target.slice(PERSON_SCHEME.length));
      if (id && !recipients.includes(id)) recipients.push(id);
    }
    const found = block(link.block);
    let text = found?.text ?? "";
    if (link.alias) text = text.replace(link.alias, " ");
    text = text.replace(/\s+/g, " ").trim().slice(0, REMINDER_TEXT_MAX);
    out.push({ at: parsed.at, ref, text, blockId: found?.id ?? null, recipients });
  }
  return out;
}

// The rows a document should have for one person, given the ones it has: a reminder whose time is
// unchanged keeps its id and whether it was dismissed; a new time is a new reminder.
export function mergeReminders(
  existing: readonly Reminder[],
  found: readonly ReminderMention[],
  base: { workspaceId: string; documentId: string; now: string; id: () => string },
): Reminder[] {
  const free = [...existing];
  return found.map((mention) => {
    const exact = free.findIndex((r) => r.at === mention.at && r.ref === mention.ref);
    const index = exact >= 0 ? exact : free.findIndex((r) => r.at === mention.at);
    const kept = index >= 0 ? free.splice(index, 1)[0]! : null;
    return {
      id: kept?.id ?? base.id(),
      workspaceId: base.workspaceId,
      documentId: base.documentId,
      at: mention.at,
      ref: mention.ref,
      text: mention.text,
      blockId: mention.blockId,
      dismissedAt: kept?.dismissedAt ?? null,
      createdAt: kept?.createdAt ?? base.now,
    };
  });
}

export function sameReminders(a: readonly Reminder[], b: readonly Reminder[]): boolean {
  return (
    a.length === b.length &&
    a.every((r, i) => {
      const o = b[i]!;
      return r.id === o.id && r.ref === o.ref && r.text === o.text && r.blockId === o.blockId;
    })
  );
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// The reminders in what `@lydie/markdown`'s `extract` returns.
export function remindersOf(extracted: {
  links: readonly ReminderLink[];
  blocks: readonly { index: number; text: string; id: string | null }[];
}): ReminderMention[] {
  if (!extracted.links.some((l) => l.target.startsWith(REMIND_SCHEME))) return [];
  return remindersIn(
    extracted.links.filter((l) => l.block >= 0),
    (index) => extracted.blocks.find((b) => b.index === index) ?? null,
  );
}
