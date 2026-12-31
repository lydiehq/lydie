import { expect, test } from "bun:test";

import { gettingStartedId, starterId } from "@lydie/contract";

import { changedPages } from "./changed-pages.ts";

const WORKSPACE = "01973200-0000-7000-8000-000000000000";
const MADE = "2026-12-31T10:00:00.000Z";
const at = (seconds: number) => new Date(Date.parse(MADE) + seconds * 1000).toISOString();
const starters = [
  { id: gettingStartedId(WORKSPACE), updatedAt: at(0) },
  { id: starterId(WORKSPACE, "reading-list"), updatedAt: at(1) },
  { id: starterId(WORKSPACE, "book-1"), updatedAt: at(2) },
];
const count = (...pages: { id: string; updatedAt: string }[]) =>
  changedPages(pages, WORKSPACE, null, MADE);

test("a page written seconds after the workspace was made is the person's", () => {
  expect(count(...starters)).toBe(0);
  expect(count(...starters, { id: "mine", updatedAt: at(2) })).toBe(1);
});

test("a starter page counts once it is changed", () => {
  expect(count({ id: gettingStartedId(WORKSPACE), updatedAt: at(60) })).toBe(1);
});

test("counted from a time, whatever the page", () => {
  const pages = [...starters, { id: "mine", updatedAt: at(100) }];
  expect(changedPages(pages, WORKSPACE, at(50), MADE)).toBe(1);
});
