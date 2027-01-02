// How often a file's text is not what the hosted core makes of it. Each file of the folders given is
// written as a page's body, then changed in one place as another program would, and read back.
// bun scripts/live/bytes.ts <folder>...
import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

import { readContent } from "@lydie/bridge-fs";

import { api, newUser, newWorkspace, readBodies } from "./core.ts";

function* files(at: string): Generator<string> {
  for (const entry of readdirSync(at, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    if (entry.isDirectory()) yield* files(join(at, entry.name));
    else if (extname(entry.name) === ".md") yield join(at, entry.name);
  }
}

const user = await newUser("bytes");
const { id: workspaceId } = await newWorkspace(user, "Bytes");
const counts = { files: 0, created: 0, edited: 0, again: 0, lost: 0 };
const kinds = new Map<string, number>();
const note = (kind: string) => kinds.set(kind, (kinds.get(kind) ?? 0) + 1);

function kindOf(sent: string, back: string): string {
  if (back.trimEnd() === sent.trimEnd()) return "line ends at the end of the file";
  if (back.replace(/\r\n/g, "\n") === sent.replace(/\r\n/g, "\n")) return "CRLF";
  const words = (text: string) => (text.match(/[\p{L}\p{N}]+/gu) ?? []).sort().join(" ");
  return words(back) === words(sent) ? "the same words, written otherwise" : "other words";
}

for (const folder of process.argv.slice(2)) {
  for (const path of files(folder)) {
    const body = readContent(readFileSync(path, "utf8")).body;
    counts.files++;
    const { id } = await api<{ id: string }>(user.token, "/v1/documents", {
      workspaceId,
      title: `File ${counts.files}`,
      markdown: body,
    });
    const first = (await readBodies(user, [id])).get(id)!;
    if (first !== body) {
      counts.created++;
      const kind = kindOf(body, first);
      note(`new: ${kind}`);
      if (kind === "other words") {
        counts.lost++;
        console.log(path, JSON.stringify(body.slice(0, 150)), JSON.stringify(first.slice(0, 150)));
      }
    }
    const edited = `${first.replace(/\n*$/, "")}\n\nAn edit from outside.\n`;
    await api(user.token, `/v1/documents/${id}/body`, { markdown: edited }, "PATCH");
    const second = (await readBodies(user, [id])).get(id)!;
    if (second !== edited) {
      counts.edited++;
      note(`edited: ${kindOf(edited, second)}`);
    }
    await api(user.token, `/v1/documents/${id}/body`, { markdown: second }, "PATCH");
    if ((await readBodies(user, [id])).get(id) !== second) counts.again++;
  }
}
console.log(counts, Object.fromEntries(kinds));
