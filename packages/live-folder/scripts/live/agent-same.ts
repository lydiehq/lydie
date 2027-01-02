// The same calls of an agent on two workspaces made alike, one of which has live folders on it: the
// answers have to be the same. bun scripts/live/agent-same.ts [--rounds=40]
import { parseArgs } from "node:util";

import { newWorld } from "./world.ts";
import type { World } from "./world.ts";

const { values } = parseArgs({ options: { rounds: { type: "string", default: "40" } } });

const UUID = /[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/g;
const TIME = /\d{4}-\d\d-\d\dT[\d:.]+Z/g;

// Ids by when they were first seen, without times and what the two are called by.
function namer(world: World) {
  const names = new Map<string, string>();
  return (answer: unknown) =>
    JSON.stringify(answer)
      .replaceAll(world.ada.id, "ada")
      .replaceAll(`/w/${world.slug}/`, "/w/slug/")
      .replace(UUID, (id) => {
        const key = id.replaceAll("-", "");
        if (!names.has(key)) names.set(key, `id${names.size}`);
        return names.get(key)!;
      })
      .replace(TIME, "time");
}

async function play(world: World): Promise<string[]> {
  const same = namer(world);
  const answers: string[] = [];
  const cloud = [...(await world.cloud()).values()];
  const byTitle = (title: string) => cloud.find((p) => p.title === title)!.id;
  const call = async (name: string, input: Record<string, unknown>) => {
    const answer = await world.agent.call<Record<string, unknown>>(name, input);
    answers.push(`${name} ${same(answer)}`);
    // Folders have the time to do what they do with it.
    await Bun.sleep(50);
    return answer;
  };
  for (let i = 0; i < Number(values.rounds); i++) {
    // Every twentieth is a folder.
    const id = byTitle(`Note ${i + 1 + Math.floor(i / 19)}`);
    const read = (await call("fetch_doc", { id })) as {
      body: { markdown: string; version: string };
    };
    const line = read.body.markdown.split("\n").find((l) => l.includes("p0"))!;
    await call("update_doc", {
      id,
      expectedVersion: read.body.version,
      edits: [
        { type: "replace", oldStr: line, newStr: `${line} agent${i}` },
        { type: "append", newStr: `agent${i} at the end` },
      ],
    });
    await call("fetch_doc", { id });
    await call("search", { query: `agent${i}` });
    await call("write_database_rows", {
      databaseId: world.tasks,
      rows: [{ title: `Agent row ${i}`, values: { [world.key.note]: `value${i}` } }],
    });
    await call("query_database", { databaseId: world.tasks, window: { offset: 0, limit: 50 } });
    if (i % 4 === 0) await call("move_doc", { id, parentId: byTitle("Folder 1") });
    if (i % 4 === 1) await call("update_doc", { id, title: `Agent called ${i}` });
    if (i % 4 === 2) await call("delete_doc", { id });
    if (i % 4 === 3) {
      await call("create_doc", { title: `Agent page ${i}`, parentId: id, markdown: `new ${i}\n` });
    }
    await call("list_docs", { rootId: byTitle("Folder 1") });
  }
  return answers;
}

const without = await newWorld({ pages: 200, computers: 0 });
const plain = await play(without);
const withFolders = await newWorld({ pages: 200 });
const attached = await play(withFolders);
let differences = 0;
for (const [i, answer] of plain.entries()) {
  if (answer === attached[i]) continue;
  if (differences++ < 5) {
    const at = [...answer].findIndex((c, k) => c !== attached[i]![k]);
    console.log(`call ${i}: …${answer.slice(Math.max(0, at - 120), at + 120)}`);
    console.log(`   with: …${attached[i]!.slice(Math.max(0, at - 120), at + 120)}`);
  }
}
console.log(`${plain.length} calls, ${differences} answers that differ`);
await without.close();
await withFolders.close();
process.exit(differences ? 1 : 0);
