// How long an edit takes from a file to another person's editor, and from the editor to the file.
// bun scripts/live/latency.ts [--count=100] [--pages=1000]
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";

import { newWorld } from "./world.ts";

const { values } = parseArgs({
  options: {
    count: { type: "string", default: "100" },
    pages: { type: "string", default: "1000" },
  },
});
const count = Number(values.count);
const world = await newWorld({ pages: Number(values.pages), web: true });
const web = world.web!;
const [a] = world.computers;
const page = [...(await world.cloud()).values()].find(
  (p) => p.parentId !== null && /\bn\d+p0\b/.test(p.markdown),
)!;
const marker = /\bn\d+p0\b/.exec(page.markdown)![0];
await web.show(page.id, marker);
const path = a!.paths().get(page.id)!;

async function until(isDone: () => Promise<boolean> | boolean, limit: number): Promise<number> {
  const started = performance.now();
  while (!(await isDone())) {
    if (performance.now() - started > limit) return Infinity;
    await Bun.sleep(5);
  }
  return performance.now() - started;
}

function summary(name: string, ms: number[], bar: number) {
  const sorted = [...ms].sort((x, y) => x - y);
  const at = (q: number) =>
    Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]!);
  console.log(
    `${name}: p50 ${at(0.5)} ms, p95 ${at(0.95)} ms, max ${at(1)} ms, of ${ms.length}; the bar is ${bar} ms: ${at(0.95) <= bar ? "pass" : "FAIL"}`,
  );
}

const toWeb: number[] = [];
for (let i = 0; i < count; i++) {
  const word = `file${i}x`;
  a!.edit(path, (text) => text.replace(new RegExp(`(${marker}[^\\n]*)`), `$1 ${word}`));
  // Seen from inside the page, so that asking does not add to it.
  const started = performance.now();
  await web.page.waitForFunction(
    (w) => document.querySelector("[data-doc-content]")?.textContent?.includes(w),
    word,
    { timeout: 30_000, polling: 20 },
  );
  toWeb.push(performance.now() - started);
  await Bun.sleep(Math.random() * 400);
}
summary("file to web", toWeb, 5_000);

const toFile: number[] = [];
for (let i = 0; i < count; i++) {
  const word = `web${i}x`;
  await web.type(marker, ` ${word}`, 10);
  toFile.push(await until(() => a!.read(path)?.includes(word) === true, 60_000));
  await Bun.sleep(Math.random() * 400);
}
summary("web to file, with pauses", toFile, 10_000);

// Someone who types for a minute without a pause of two seconds.
const typed = new Map<string, number>();
const seen = new Map<string, number>();
let writes = 0;
let last = a!.read(path);
const look = setInterval(() => {
  const now = a!.read(path);
  if (now !== last) writes++;
  last = now;
  for (const word of typed.keys()) {
    if (!seen.has(word) && now?.includes(word)) seen.set(word, performance.now());
  }
}, 20);
const end = performance.now() + 60_000;
for (let i = 0; performance.now() < end; i++) {
  const word = `long${i}x`;
  await web.type(marker, ` ${word}`, 60);
  typed.set(word, performance.now());
}
await until(() => seen.size === typed.size, 60_000);
clearInterval(look);
summary(
  "web to file, typing without a pause",
  [...typed].map(([word, at]) => (seen.get(word) ?? Infinity) - at),
  10_000,
);
console.log(`the file was written ${writes} times in that minute, for ${typed.size} words`);
console.log(`starting, ms: ${world.computers.map((c) => JSON.stringify(c.started)).join(" ")}`);
if (!existsSync(a!.folder)) throw new Error("the folder is gone");
await world.close();
process.exit(0);
