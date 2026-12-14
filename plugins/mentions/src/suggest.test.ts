import { describe, expect, test } from "bun:test";

import { formatDate } from "@lydie/plugin-api";

import {
  dateMentions,
  MENTION_QUERY,
  parseWhen,
  personHref,
  reminderMentions,
  userIdOf,
} from "./suggest.ts";

const now = new Date(2026, 10, 13, 10); // a Friday

describe("@ mentions", () => {
  test("offers today, tomorrow and yesterday with no query", () => {
    expect(dateMentions("", now, "YYYY-MM-DD").map((m) => m.label)).toEqual([
      "Today · 2026-11-13",
      "Tomorrow · 2026-11-14",
      "Yesterday · 2026-11-12",
    ]);
  });

  test("weekdays mean the next one; explicit dates parse in the given format", () => {
    expect(dateMentions("mon", now, "YYYY-MM-DD").map((m) => m.label)).toEqual([
      "Monday · 2026-11-16",
    ]);
    expect(dateMentions("2026-12-01", now, "DD.MM.YYYY")[0]?.label).toBe("01.12.2026");
    expect(dateMentions("zzz", now, "YYYY-MM-DD")).toEqual([]);
  });

  test("person links round-trip their id", () => {
    expect(userIdOf(personHref("user 1"))).toBe("user 1");
    expect(userIdOf("https://x")).toBeNull();
  });
});

describe("reminders", () => {
  // A Wednesday.
  const wednesday = new Date(2026, 11, 16, 14, 20);
  const at = (phrase: string) => {
    const date = parseWhen(phrase, wednesday);
    return date ? formatDate(date, "YYYY-MM-DD HH:mm") : null;
  };

  test("a day, a time, or both", () => {
    expect(at("tomorrow")).toBe("2026-12-17 09:00");
    expect(at("fri 9am")).toBe("2026-12-18 09:00");
    expect(at("wednesday at 1pm")).toBe("2026-12-23 13:00");
    expect(at("2026-12-24 18:30")).toBe("2026-12-24 18:30");
    expect(at("7 pm")).toBe("2026-12-16 19:00");
    expect(at("9")).toBe("2026-12-17 09:00");
    expect(at("noon")).toBe("2026-12-17 12:00");
    expect(at("today")).toBe("2026-12-16 15:00");
    expect(at("today 16:45")).toBe("2026-12-16 16:45");
  });

  test("a span from now", () => {
    expect(at("in 2 hours")).toBe("2026-12-16 16:20");
    expect(at("30m")).toBe("2026-12-16 14:50");
    expect(at("in 3 days")).toBe("2026-12-19 09:00");
    expect(at("1 week")).toBe("2026-12-23 09:00");
  });

  test("nothing for what it does not understand", () => {
    expect(at("soon")).toBeNull();
    expect(at("fri 9am to call the bank")).toBeNull();
    expect(at("25:00")).toBeNull();
    expect(at("13pm")).toBeNull();
  });

  test("offered after @remind", () => {
    expect(reminderMentions("re", wednesday)).toEqual([]);
    expect(reminderMentions("remind", wednesday).map((m) => m.label)).toEqual([
      "Remind me · Wed 16 Dec 2026, 15:20",
      "Remind me · Thu 17 Dec 2026, 09:00",
      "Remind me · Mon 21 Dec 2026, 09:00",
    ]);
    expect(reminderMentions("remind fri 9am", wednesday).map((m) => m.label)).toEqual([
      "Remind me · Fri 18 Dec 2026, 09:00",
    ]);
    expect(reminderMentions("remind whenever", wednesday)).toEqual([]);
    expect(reminderMentions("remember fri", wednesday)).toEqual([]);
  });

  test("the query runs past spaces only after remind", () => {
    const query = (text: string) => MENTION_QUERY.exec(text)?.[1];
    expect(query("see @remind fri 9am")).toBe("remind fri 9am");
    expect(query("see @Anna")).toBe("Anna");
    expect(query("see @Anna Smith")).toBeUndefined();
    expect(query("mail@remind fri")).toBeUndefined();
  });
});
