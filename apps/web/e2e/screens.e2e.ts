// The contracts' recordings on the web app, in headless Chromium: `bun run test:e2e:screens` (builds first).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Recording } from "@lydie/contract/screens";
import type { Browser } from "playwright";

import { RECORDINGS } from "../../../scripts/screens/recordings.ts";
import { launch, startServer } from "./helpers.ts";
import type { Server } from "./helpers.ts";
import { deleteAccount, signIn } from "./screens/account.ts";
import { comments } from "./screens/comments.ts";
import { play } from "./screens/replay.ts";
import type { Reading } from "./screens/replay.ts";
import { search } from "./screens/search.ts";
import { trash } from "./screens/trash.ts";

const readings = { trash, search, signIn, deleteAccount, comments } as unknown as Record<
  string,
  Reading<never, never, { type: string }>
>;

const NOT_HERE: Record<string, string> = {
  "comments-undo-refused": "The web's comments go with the page they are beside.",
  "deleteAccount-provider": "A web account without a password is confirmed by a recent sign-in.",
};

let server: Server;
let browser: Browser;

beforeAll(async () => {
  server = await startServer(undefined, ".e2e/screens");
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

const read = (name: string) =>
  JSON.parse(readFileSync(join(RECORDINGS, `${name}.json`), "utf8")) as Recording;

for (const [screen, reading] of Object.entries(readings))
  describe(screen, () => {
    const names = readdirSync(RECORDINGS)
      .filter((each) => each.startsWith(`${screen}-`))
      .map((file) => file.replace(/\.json$/, ""));
    test("what is left out is a recording there is", () => {
      const left = Object.keys(NOT_HERE).filter((name) => name.startsWith(`${screen}-`));
      expect(left.filter((name) => !names.includes(name))).toEqual([]);
    });
    for (const name of names.filter((each) => !(each in NOT_HERE)))
      test(name, async () => {
        const { wrong, compared, steps } = await play(browser, server.url, read(name), reading);
        console.log(`REPLAY ${name}: ${steps} steps, ${compared} things compared`);
        expect(wrong).toEqual([]);
      });
  });

// A replay that finds nothing says something only if it would have found something: each of these recordings
// is told otherwise in one place.
type Alter = (recording: Recording) => void;
type Told = Record<string, unknown> & { entries: Record<string, unknown>[] };
const start =
  (change: (state: Told) => void): Alter =>
  ({ start }) =>
    change(start.state as Told);
const step =
  (at: number, change: (expected: Recording["steps"][number]["expect"]) => void): Alter =>
  ({ steps }) =>
    change(steps[at - 1]!.expect);

const altered: [string, string, Alter][] = [
  ["trash-hosted", "a right too many", start(({ entries }) => (entries[1]!.canDelete = true))],
  ["trash-hosted", "another order", start(({ entries }) => entries.reverse())],
  ["trash-local", "other words", start(({ entries }) => (entries[0]!.detail = "Deleted Jan 5"))],
  ["trash-local", "a page not gone to", step(3, (expected) => (expected.effects = []))],
  ["trash-empty", "a failure not told", step(2, (expected) => (expected.effects = []))],
  ["trash-failed", "no way to try again", start((state) => (state.retry = null))],
  ["search-local", "another heading", start((state) => (state.heading = "Recent"))],
  ["search-local", "a page not found", step(1, (expected) => (expected.patches = []))],
  ["signIn-password", "another error", step(2, (expected) => (expected.patches = []))],
  ["deleteAccount-password", "no code asked for", start((state) => (state.code = null))],
  ["comments-yours", "someone else's name", start((state) => (said(state).by = "Ada"))],
  ["comments-yours", "nothing to delete", start((state) => (said(state).canDelete = false))],
];
const said = (state: Told) => (state.threads as Record<string, unknown>[])[0]!;

describe("a recording that is altered is not passed", () => {
  for (const [name, what, alter] of altered)
    test(`${name}: ${what}`, async () => {
      const recording = read(name);
      const before = JSON.stringify(recording);
      alter(recording);
      expect(JSON.stringify(recording)).not.toBe(before);
      const reading = readings[recording.screen]!;
      const { wrong } = await play(browser, server.url, recording, reading, 1000);
      expect(wrong.length).toBeGreaterThan(0);
    });
});
