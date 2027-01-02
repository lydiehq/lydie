// Random work on one cloud workspace from every side, and what has to hold once it has settled.
// bun scripts/live/fuzz.ts --seeds=1-20 [--steps=40] [--pages=1000] [--web] [--log] [--per-world=10]
import { appendFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { check, newWritten } from "./check.ts";
import type { Written } from "./check.ts";
import type { Computer } from "./computer.ts";
import { api } from "./core.ts";
import { newWorld } from "./world.ts";
import type { World } from "./world.ts";

const { values } = parseArgs({
  options: {
    seeds: { type: "string", default: "1-10" },
    steps: { type: "string", default: "40" },
    pages: { type: "string", default: "1000" },
    "per-world": { type: "string", default: "10" },
    web: { type: "boolean", default: false },
    log: { type: "boolean", default: false },
    out: { type: "string" },
  },
});

const ACTIONS = [
  "diskAppend",
  "diskAppend",
  "diskWord",
  "diskWord",
  "diskTwoPlaces",
  "diskTwoPlaces",
  "diskSharedLine",
  "diskSharedLine",
  "diskSharedLine",
  "diskSharedLine",
  "diskCreate",
  "diskCreateRow",
  "diskRowValue",
  "diskRename",
  "diskMove",
  "diskDelete",
  "webType",
  "webType",
  "webType",
  "agentTwoPlaces",
  "agentTwoPlaces",
  "agentSharedLine",
  "agentSharedLine",
  "agentSharedLine",
  "agentRow",
  "agentRename",
  "agentMove",
  "agentSearch",
  "appTrash",
  "appRestore",
  "appRowValue",
  "viewOnly",
  "unshare",
  "shareAgain",
  "shareAgain",
  "toggle",
  "toggle",
  "toggle",
  "restart",
  "kill",
  "pause",
] as const;

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MARKER = /\b[nr]\d+p([0-6])\b/g;
const markersIn = (text: string) => [...text.matchAll(MARKER)].map((m) => m[0]);

// A word at the end of the line that has `marker`.
const withWord = (text: string, marker: string, word: string) =>
  text.replace(new RegExp(`^(.*\\b${marker}\\b.*?)([ \\t]*)$`, "m"), `$1 ${word}$2`);
const withEnd = (text: string, word: string) => `${text.replace(/\n*$/, "")}\n\n${word} added\n`;

async function play(world: World, seed: number, steps: number) {
  const random = rng(seed);
  const written = newWritten();
  const restricted = new Set<string>();
  const cloud = await world.cloud();
  const notes = [...cloud.values()]
    .filter((p) => !p.deletedAt && markersIn(p.markdown).length > 0 && p.parentId !== null)
    .sort((a, b) => (a.title < b.title ? -1 : 1));
  const among = Array.from({ length: 5 }, () => notes[Math.floor(random() * notes.length)]!.id);
  const rows = notes.filter((p) => p.parentId === world.tasks).slice(0, 6);
  const tokens = (text: string, marker: string | null, by: string, isValue = false) =>
    void written.tokens.push({ text, marker, by, isValue });
  const agentRead = new Map<string, string>();
  const names = new Map<string, number>();

  for (let i = 0; i < steps; i++) {
    const action = ACTIONS[Math.floor(random() * ACTIONS.length)]!;
    const computer = world.computers[Math.floor(random() * world.computers.length)]!;
    const [r1, r2, r3] = [random(), random(), random()];
    const wait = random() < 0.5 ? random() * 400 : 0;
    const id = among[Math.floor(r1 * among.length)]!;
    const word = `s${seed}t${i}`;
    const by = `${action} ${computer.name} step ${i}`;
    names.set(action, (names.get(action) ?? 0) + 1);
    if (values.log) console.log(i, action, computer.name, computer.isOnline, cloud.get(id)?.title);
    const path = action.startsWith("disk") ? computer.paths().get(id) : undefined;
    const isForbidden = computer.user === world.bob && restricted.has(id);
    const forbid = (...words: string[]) => {
      if (isForbidden) written.forbidden.push(...words.map((token) => ({ token, id })));
    };
    switch (action) {
      case "diskAppend":
        if (path && computer.edit(path, (text) => withEnd(text, word))) {
          tokens(word, null, by);
          forbid(word);
        }
        break;
      case "diskWord": {
        let marker: string | undefined;
        const isDone =
          path !== undefined &&
          computer.edit(path, (text) => {
            const all = markersIn(text);
            marker = all[Math.floor(r2 * all.length)];
            return marker ? withWord(text, marker, word) : null;
          });
        if (isDone) {
          tokens(word, marker!, by);
          forbid(word);
        }
        break;
      }
      case "diskTwoPlaces": {
        let marker: string | undefined;
        const isDone =
          path !== undefined &&
          computer.edit(path, (text) => {
            marker = markersIn(text)[0];
            return marker ? withEnd(withWord(text, marker, `${word}a`), `${word}b`) : null;
          });
        if (isDone) {
          tokens(`${word}a`, marker!, by);
          tokens(`${word}b`, null, by);
          forbid(`${word}a`, `${word}b`);
        }
        break;
      }
      case "diskSharedLine": {
        let marker: string | undefined;
        const isDone =
          path !== undefined &&
          computer.edit(path, (text) => {
            marker = markersIn(text).find((m) => m.endsWith("p1"));
            return marker && /\bshared\b/.test(text)
              ? text.replace("shared", `shared ${word}`)
              : null;
          });
        if (isDone) {
          tokens(word, marker!, by);
          forbid(word);
        }
        break;
      }
      case "diskCreate": {
        const title = `Made ${word}`;
        computer.write(`${title}.md`, `${word} added\n`);
        written.made.push(title);
        tokens(word, null, by);
        break;
      }
      case "diskCreateRow": {
        const title = `Row ${word}`;
        computer.write(
          `Live tasks/${title}.md`,
          `---\n${world.key.note}: ${word}v\n---\n${word} added\n`,
        );
        written.made.push(title);
        tokens(word, null, by);
        tokens(`${word}v`, null, by, true);
        break;
      }
      case "diskRowValue": {
        const row = rows[Math.floor(r2 * rows.length)]!;
        const at = computer.paths().get(row.id);
        const line = new RegExp(`^${world.key.note}: .*$`, "m");
        let was = "";
        const isDone =
          at !== undefined &&
          computer.edit(at, (text) => {
            was = line.exec(text)?.[0] ?? "";
            return was ? text.replace(line, `${world.key.note}: ${word}`) : null;
          });
        // Of two values the later one stays, and which that is the server says.
        if (isDone) {
          tokens(word, null, by, true);
          for (const t of written.tokens)
            if (t.isValue && !t.by.includes("Row ")) written.replaced.add(t.text);
        }
        break;
      }
      case "diskRename":
      case "diskMove": {
        if (!path) break;
        const folders = [...computer.paths().values()].filter((p) => /^Folder \d+\.md$/.test(p));
        const into = folders[Math.floor(r2 * folders.length)]?.slice(0, -3) ?? "";
        const folder = action === "diskMove" ? into : path.slice(0, path.lastIndexOf("/"));
        const file =
          action === "diskMove" ? path.slice(path.lastIndexOf("/") + 1) : `Named ${word}.md`;
        computer.move(path, folder ? `${folder}/${file}` : file);
        break;
      }
      case "diskDelete": {
        if (!path || r2 > 0.5) break;
        const text = computer.read(path) ?? "";
        const page = (await world.cloud()).get(id)?.markdown ?? "";
        for (const t of written.tokens) {
          if (text.includes(t.text) && !page.includes(t.text)) written.deleted.add(t.text);
        }
        computer.delete(path);
        break;
      }
      case "webType": {
        if (!world.web) break;
        const page = (await world.cloud()).get(id);
        if (!page || page.deletedAt) break;
        // Lists and quotes hold paragraphs too; one that is there is enough.
        const all = markersIn(page.markdown);
        const marker = all[Math.floor(r2 * all.length)];
        if (!marker) break;
        await world.web.show(id, marker);
        await world.web.type(marker, ` ${word}`, 20);
        tokens(word, marker, by);
        break;
      }
      case "agentTwoPlaces": {
        const read = agentRead.get(id);
        const doc = await world.agent.call<{ body: { markdown: string } | null }>("fetch_doc", {
          id,
        });
        if (doc?.body) agentRead.set(id, doc.body.markdown);
        const from = read ?? doc?.body?.markdown;
        const marker = from && markersIn(from)[0];
        if (!marker) break;
        const line = from.split("\n").find((l) => l.includes(marker))!;
        const isDone = await world.agent.call("update_doc", {
          id,
          edits: [
            { type: "replace", oldStr: line, newStr: `${line} ${word}a` },
            { type: "append", newStr: `${word}b added` },
          ],
        });
        if (!isDone) break;
        tokens(`${word}a`, marker, by);
        tokens(`${word}b`, null, by);
        break;
      }
      case "agentSharedLine": {
        const doc = await world.agent.call<{ body: { markdown: string } | null }>("fetch_doc", {
          id,
        });
        const marker = markersIn(doc?.body?.markdown ?? "").find((m) => m.endsWith("p1"));
        if (!marker) break;
        const edits = [{ type: "replace", oldStr: "shared", newStr: `shared ${word}` }];
        if (await world.agent.call("update_doc", { id, edits })) tokens(word, marker, by);
        break;
      }
      case "agentRow": {
        const title = `Row ${word}`;
        const rowsIn = [
          { title, values: { [world.key.note]: `${word}v` }, markdown: `${word} added\n` },
        ];
        const isDone = await world.agent.call("write_database_rows", {
          databaseId: world.tasks,
          rows: rowsIn,
        });
        if (!isDone) throw new Error("the agent could not make a row");
        written.made.push(title);
        tokens(word, null, by);
        tokens(`${word}v`, null, by, true);
        break;
      }
      case "agentRename":
        await world.agent.call("update_doc", { id, title: `Called ${word}` });
        break;
      case "agentMove": {
        const folders = [...cloud.values()].filter((p) => /^Folder \d+$/.test(p.title));
        const parentId = folders[Math.floor(r2 * folders.length)]!.id;
        await world.agent.call("move_doc", { id, parentId });
        break;
      }
      case "agentSearch":
        await world.agent.call("search", { query: "shared" });
        break;
      case "appTrash":
        if (r2 < 0.5) await as(world, `/v1/documents/${id}`, undefined, "DELETE");
        break;
      case "appRestore": {
        for (const at of among) {
          if ((await world.cloud()).get(at)?.deletedAt) {
            await as(world, `/v1/documents/${at}/restore`, {});
            break;
          }
        }
        break;
      }
      case "appRowValue": {
        const row = rows[Math.floor(r2 * rows.length)]!;
        await as(
          world,
          `/v1/documents/${row.id}/properties`,
          { set: { [world.key.note]: word } },
          "PATCH",
        );
        tokens(word, null, by, true);
        for (const t of written.tokens)
          if (t.isValue && !t.by.includes("Row ")) written.replaced.add(t.text);
        break;
      }
      case "viewOnly":
      case "unshare":
        await as(world, `/v1/documents/${id}/restricted`, { restricted: true });
        if (action === "viewOnly") {
          await as(world, `/v1/documents/${id}/invite`, { email: world.bob.email, level: "view" });
        } else await revoke(world, id);
        restricted.add(id);
        break;
      case "shareAgain": {
        const at = [...restricted][Math.floor(r2 * restricted.size)];
        if (at) await shareAgain(world, at, restricted, written);
        break;
      }
      case "toggle":
        await computer.setOnline(!computer.isOnline);
        break;
      case "restart":
        await computer.stop();
        await computer.start();
        break;
      case "kill":
        await computer.kill();
        if (r2 < 0.5) {
          const at = computer.paths().get(id);
          if (at && computer.edit(at, (text) => withEnd(text, word))) {
            tokens(word, null, by);
            forbid(word);
          }
        }
        await computer.start();
        break;
      case "pause":
        await Bun.sleep(r3 * 1500);
        break;
    }
    if (wait) await Bun.sleep(wait);
  }
  for (const c of world.computers) await c.setOnline(true);
  const problems = await settled(world, written);
  for (const at of [...restricted]) await shareAgain(world, at, restricted, written);
  const after = problems.length ? problems : await settled(world, written);
  return { problems: after, written, names };
}

const as = (world: World, path: string, body: unknown, method?: string) =>
  api(world.ada.token, path, body, method).catch((error: unknown) => {
    // Refused, as it would be in the app: the page is in the trash by now.
    if (!/: 4\d\d /.test(String(error))) throw error;
  });

async function revoke(world: World, id: string): Promise<void> {
  const { grants } = await api<{ grants: { id: string; principalId: string }[] }>(
    world.ada.token,
    `/v1/documents/${id}/sharing`,
  );
  for (const grant of grants.filter((g) => g.principalId === world.bob.id)) {
    await as(world, `/v1/documents/${id}/grants/${grant.id}`, undefined, "DELETE");
  }
}

async function shareAgain(world: World, id: string, restricted: Set<string>, written: Written) {
  await revoke(world, id);
  await as(world, `/v1/documents/${id}/restricted`, { restricted: false });
  restricted.delete(id);
  // One that waited on Bob's computer until now was allowed after all.
  written.forbidden = written.forbidden.filter((f) => f.id !== id);
}

// Looks until nothing is wrong, or for as long as it may take.
async function settled(world: World, written: Written): Promise<string[]> {
  const deadline = Date.now() + 45_000;
  for (let calm = 0; calm < 2;) {
    const states = await Promise.all(world.computers.map((c: Computer) => c.state()));
    const isIdle = states.every((s) => s.idle && s.sync === "synced");
    const problems = isIdle
      ? await check(world, written)
      : [`not settled: ${JSON.stringify(states)}`];
    calm = problems.length ? 0 : calm + 1;
    if (Date.now() > deadline) return problems;
    if (problems.length || calm < 2) await Bun.sleep(calm ? 250 : 500);
  }
  return [];
}

const [from = 1, to = from] = values.seeds.split("-").map(Number);
const report = (line: string) => {
  console.log(line);
  if (values.out) appendFileSync(values.out, `${line}\n`);
};
const open = () => newWorld({ pages: Number(values.pages), web: values.web });
let world = await open();
const failed: number[] = [];
let played = 0;
for (let seed = from; seed <= to; seed++) {
  const started = performance.now();
  const copies = world.computers.reduce((n, c) => n + c.copies.length, 0);
  let result: { problems: string[]; tokens: number } = { problems: [], tokens: 0 };
  try {
    const { problems, written } = await play(world, seed, Number(values.steps));
    result = { problems, tokens: written.tokens.length };
  } catch (error) {
    result.problems.push(`stopped: ${error instanceof Error ? error.stack : String(error)}`);
  }
  played++;
  const made = world.computers.reduce((n, c) => n + c.copies.length, 0) - copies;
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  const { problems } = result;
  report(
    `seed ${seed}${values.web ? " web" : ""}: ${problems.length ? "FAIL" : "ok"}, ${result.tokens} tokens, ${made} copies, ${seconds} s`,
  );
  for (const problem of problems.slice(0, 12)) report(`  ${problem.slice(0, 900)}`);
  if (problems.length) failed.push(seed);
  // What went wrong would be found again by every seed after it.
  const isLast = seed === to;
  if (!isLast && (problems.length || played % Number(values["per-world"]) === 0)) {
    await world.close();
    world = await open();
  }
}
await world.close();
report(
  `${played - failed.length} of ${played} seeds pass${failed.length ? `; failed: ${failed.join(" ")}` : ""}`,
);
process.exit(failed.length ? 1 : 0);
