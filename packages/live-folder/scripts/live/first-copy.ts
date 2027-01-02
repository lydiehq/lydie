// What the first copy of a workspace costs, and what one that was killed halfway does over again.
// bun scripts/live/first-copy.ts [--pages=1000]
import { parseArgs } from "node:util";

import { Computer } from "./computer.ts";
import { readBodies } from "./core.ts";
import { newWorld } from "./world.ts";

const { values } = parseArgs({ options: { pages: { type: "string", default: "1000" } } });
const pages = Number(values.pages);
const since = (from: number) => Math.round(performance.now() - from);

let from = performance.now();
const world = await newWorld({ pages, computers: 0 });
console.log(`${pages} pages made in ${since(from)} ms`);
const ids = [...(await world.cloud()).keys()];
from = performance.now();
const bodies = await readBodies(world.ada, ids);
const size = [...bodies.values()].reduce((n, text) => n + text.length, 0);
console.log(`${bodies.size} bodies, ${Math.round(size / 1024)} kB, read in ${since(from)} ms`);

const whole = new Computer("whole", world.ada, world.workspaceId);
from = performance.now();
await whole.start();
console.log(`a folder in ${since(from)} ms: ${JSON.stringify(whole.started)}`);
console.log(`${whole.files().size} files`);
await whole.stop();
from = performance.now();
await whole.start();
console.log(`opened again in ${since(from)} ms: ${JSON.stringify(whole.started)}`);

for (const part of [0.3, 0.7]) {
  const halved = new Computer(`killed${part * 10}`, world.ada, world.workspaceId);
  const started = halved.start().catch(() => {});
  await Bun.sleep(1000 + (whole.started.download ?? 0) * part);
  await halved.kill();
  await started;
  from = performance.now();
  await halved.start();
  const isSame = [...whole.files()].every(([path, text]) => halved.files().get(path) === text);
  console.log(
    `killed after ${part}, then ${since(from)} ms: ${JSON.stringify(halved.started)}, the same: ${isSame && halved.files().size === whole.files().size}`,
  );
  await halved.remove();
}
await whole.remove();
await world.close();
process.exit(0);
