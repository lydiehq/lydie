import { describe, expect, test } from "bun:test";

import type { Reminder } from "@lydie/plugin-api";
import { parseReminderHref } from "@lydie/plugin-api";

import { fromNow, nextDue, snoozeEdits, snoozesAt, splitByDue } from "./reminders.ts";

const reminder = (id: string, at: string): Reminder => ({
  id,
  workspaceId: "ws",
  documentId: "doc",
  at,
  ref: `lydie:remind/${at}`,
  text: "",
  blockId: null,
  dismissedAt: null,
  createdAt: at,
});

const now = Date.parse("2026-12-16T12:00:00.000Z");
const list = [
  reminder("a", "2026-12-15T09:00:00.000Z"),
  reminder("b", "2026-12-16T12:00:00.000Z"),
  reminder("c", "2026-12-16T12:30:00.000Z"),
  reminder("d", "2026-12-20T09:00:00.000Z"),
];

describe("reminders", () => {
  test("due is at or before now", () => {
    const { due, upcoming } = splitByDue(list, now);
    expect(due.map((r) => r.id)).toEqual(["a", "b"]);
    expect(upcoming.map((r) => r.id)).toEqual(["c", "d"]);
    expect(nextDue(list, now)).toBe(Date.parse("2026-12-16T12:30:00.000Z"));
    expect(nextDue(list.slice(0, 2), now)).toBeNull();
  });

  test("snoozing rewrites every link with the target, and keeps who it is for", () => {
    const ref = "lydie:remind/2026-12-16T09:00+01:00?for=u2";
    const markdown =
      `Call [Wed 16 Dec 2026, 09:00](${ref}) and again [later](${ref}).\n` +
      "Not [this](lydie:remind/2026-12-17T09:00+01:00).\n";
    const at = new Date(2026, 11, 18, 8, 30);
    const edits = snoozeEdits(markdown, ref, at);
    expect(edits.map((e) => e.oldStr)).toEqual([
      `[Wed 16 Dec 2026, 09:00](${ref})`,
      `[later](${ref})`,
    ]);
    const written = /\[(.*)\]\((.*)\)/.exec(edits[0]!.newStr)!;
    expect(written[1]).toBe("Fri 18 Dec 2026, 08:30");
    expect(parseReminderHref(written[2]!)).toEqual({ at: at.toISOString(), for: "u2" });
    expect(snoozeEdits("Gone\n", ref, at)).toEqual([]);
  });

  test("offers only snoozes that are ahead", () => {
    expect(snoozesAt(new Date(2026, 11, 16, 10)).map((s) => s.id)).toEqual([
      "hour",
      "evening",
      "tomorrow",
      "week",
    ]);
    expect(snoozesAt(new Date(2026, 11, 16, 17, 55)).map((s) => s.id)).toEqual([
      "hour",
      "tomorrow",
      "week",
    ]);
  });

  test("says how far away", () => {
    expect(fromNow(now + 20 * 60_000, now, "en")).toBe("in 20 minutes");
    expect(fromNow(now - 3 * 3_600_000, now, "en")).toBe("3 hours ago");
    expect(fromNow(now + 24 * 3_600_000, now, "en")).toBe("tomorrow");
  });
});
