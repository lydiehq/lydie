import { setTimeout as sleep } from "node:timers/promises";

import { readContent } from "@lydie/bridge-fs";
import { isLydieError } from "@lydie/contract";
import { META, pageFile } from "@lydie/relay";
import { append, TestRelay } from "@lydie/relay/testing";

import { cleanup, joinDevice, publish, quiesce } from "./device.ts";
import type { Device } from "./device.ts";

export type FuzzResult = {
  seed: number;
  problems: string[];
  actions: Record<string, number>;
  conflicts: number;
  ms: number;
};

const ACTIONS = [
  "opAppend",
  "opAppend",
  "opAppend",
  "opProperty",
  "editorType",
  "editorType",
  "editorType",
  "editorClose",
  "opCreate",
  "opRename",
  "opRename",
  "opRenameTaken",
  "opMove",
  "opMove",
  "opTrash",
  "opRestore",
  "opRowCreate",
  "opRowValue",
  "opRowValue",
  "diskAppend",
  "diskAppend",
  "diskSharedLine",
  "diskSharedLine",
  "diskCreate",
  "diskMove",
  "diskDelete",
  "toggle",
  "toggle",
  "toggle",
  "pause",
  "pause",
  "restart",
  "restart",
] as const;

export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const INITIAL = {
  "One.md": "one, see [[Two]] and [[Three]]\n\nshared line\n",
  "Two.md": "---\ntags: [a]\n---\ntwo, see [[One]]\n\nshared line\n",
  "Folder/Three.md": "three\n\nshared line\n",
  "Folder/Four.md": "four\r\nwith crlf\r\n",
};

const holds = (text: string, token: string) => new RegExp(`\\b${token}\\b`).test(text);

// What was written during a run, to look for at its end.
type Written = {
  tokens: Set<string>;
  // Values written to each row, and to each document's own property.
  values: Map<string, Set<string>>;
  // What notes held when another program deleted them, and whether their folder stayed.
  deleted: { by: Device; id: string; text: string; stayed: boolean }[];
  // Every name a document was ever given.
  names: Set<string>;
};

export async function fuzz(
  seed: number,
  steps: number,
  options: { log?: boolean; disk?: boolean; timeout?: number } = {},
): Promise<FuzzResult> {
  const started = performance.now();
  const random = rng(seed);
  const pick = <T>(items: readonly T[]): T | undefined =>
    items[Math.floor(random() * items.length)];
  const relay = new TestRelay(8);
  const devices: Device[] = [];
  const problems: string[] = [];
  const actions: Record<string, number> = {};
  const written: Written = {
    tokens: new Set(),
    values: new Map(),
    deleted: [],
    names: new Set(["One", "Two", "Three", "Four", "Folder", "Tasks", "Row 0", "Row 1", "Row 2"]),
  };
  const settle = { timeout: options.timeout ?? 30_000, rescan: options.disk ?? false };
  const disk = { disk: options.disk ?? false };
  try {
    const a = await publish("a", relay, INITIAL, disk);
    devices.push(a);
    const db = await a.vault.runtime.ops.database.create({
      workspaceId: a.vault.workspaceId,
      title: "Tasks",
    });
    const databaseId = db.database.id;
    const note = await a.vault.runtime.ops.database.addProperty({
      databaseId,
      name: "Note",
      type: "text",
    });
    for (let i = 0; i < 3; i++) {
      const row = await a.vault.runtime.ops.database.createRow({
        databaseId,
        title: `Row ${i}`,
        values: { [note.id]: `start${i}` },
      });
      written.values.set(row.id, new Set([`start${i}`]));
    }
    await quiesce(relay, devices, settle);
    devices.push(await joinDevice("b", relay, disk), await joinDevice("c", relay, disk));
    await quiesce(relay, devices, settle);

    const online = new Set(devices);
    for (let i = 0; i < steps; i++) {
      // Drawn before anything is awaited, so a seed's choices do not depend on timing.
      const d = devices[Math.floor(random() * devices.length)]!;
      const action = pick(ACTIONS)!;
      const [r1, r2, r3] = [random(), random(), random()];
      const wait = random() < 0.3 ? Math.floor(random() * 10) : 0;
      actions[action] = (actions[action] ?? 0) + 1;
      const token = `tok${seed}x${i}`;
      const { ops } = d.vault.runtime;
      const { workspaceId, bridge, store } = d.vault;
      // By path: ids are random, and a seed picks the same documents every time.
      const listed = await store.listTree(workspaceId, { includeDeleted: true });
      const paths = new Map(listed.map((t) => [t.id, bridge.pathOf(t.id) ?? ""]));
      const tree = listed.sort((x, y) => (paths.get(x.id)! < paths.get(y.id)! ? -1 : 1));
      const at = <T>(items: readonly T[], r: number) => items[Math.floor(r * items.length)];
      const live = tree.filter((t) => !t.deletedAt);
      const notes = live.filter((t) => bridge.pathOf(t.id)?.endsWith(".md"));
      const doc = at(notes, r1);
      const any = at(live, r1);
      const path = doc ? bridge.pathOf(doc.id) : null;
      if (options.log) {
        console.log(i, d.name, online.has(d) ? "" : "(offline)", action, path ?? "", any?.title);
      }
      const name = `${action.slice(0, 1).toUpperCase()}${i}${d.name}`;
      try {
        switch (action) {
          case "opAppend": {
            if (!doc) break;
            for (let attempt = 0; ; attempt++) {
              const body = (await store.getDoc(doc.id))?.body;
              try {
                await ops.doc.updateBody({
                  id: doc.id,
                  markdown: `${body?.markdown ?? ""}\n${token}\n`,
                  ...(body ? { expectedVersion: body.version } : {}),
                });
                break;
              } catch (error) {
                if (!isLydieError(error) || error.code !== "conflict" || attempt === 5) throw error;
              }
            }
            written.tokens.add(token);
            break;
          }
          case "editorType": {
            // As an open page takes it: into the client's document, which stays open.
            if (!doc || !d.client.has(doc.id) || !d.client.mayWrite(doc.id)) break;
            append(d.client.doc(doc.id), token);
            // Kept from here on, also if the app is killed.
            await d.client.save();
            written.tokens.add(token);
            break;
          }
          case "editorClose":
            if (doc) d.client.close(doc.id);
            break;
          case "opProperty":
            if (!doc) break;
            await ops.doc.setProperties({ id: doc.id, set: { [`p${i}`]: token } });
            written.tokens.add(token);
            break;
          case "opCreate":
            written.names.add(name);
            await ops.doc.create({
              workspaceId,
              title: name,
              markdown: `${token}\n`,
              parentId: r2 < 0.4 ? (any?.id ?? null) : null,
            });
            written.tokens.add(token);
            break;
          case "opRename":
            written.names.add(name);
            if (any) await ops.doc.rename({ id: any.id, title: name });
            break;
          case "opRenameTaken": {
            const siblings = live.filter((t) => t.parentId === any?.parentId && t.id !== any.id);
            const other = at(siblings, r2);
            if (any && other) await ops.doc.rename({ id: any.id, title: other.title });
            break;
          }
          case "opMove": {
            const target = r2 < 0.3 ? null : at(live, r3);
            if (any && target?.id !== any.id) {
              await ops.doc.move({ id: any.id, parentId: target?.id ?? null });
            }
            break;
          }
          case "opTrash":
            if (any) await ops.doc.delete({ id: any.id });
            break;
          case "opRestore": {
            const gone = at(
              tree.filter((t) => t.deletedAt),
              r1,
            );
            if (gone) await ops.doc.restore({ id: gone.id });
            break;
          }
          case "opRowCreate": {
            written.names.add(name);
            const row = await ops.database.createRow({
              databaseId,
              title: name,
              values: { [note.id]: token },
            });
            written.values.set(row.id, new Set([token]));
            break;
          }
          case "opRowValue": {
            const row = at(
              live.filter((t) => t.parentId === databaseId),
              r1,
            );
            if (!row) break;
            const values = written.values.get(row.id) ?? new Set();
            const set = { [note.id]: token };
            await ops.database.setValues({ databaseId, rowIds: [row.id], set });
            written.values.set(row.id, values.add(token));
            break;
          }
          case "diskAppend":
            if (path && (await d.edit(path, (text) => `${text}\n${token}\n`))) {
              written.tokens.add(token);
            }
            break;
          case "diskSharedLine":
            if (!path) break;
            if (
              await d.edit(path, (text) =>
                text.includes("shared line")
                  ? text.replace("shared line", `shared line ${token}`)
                  : null,
              )
            ) {
              written.tokens.add(token);
            }
            break;
          case "diskCreate":
            written.names.add(name);
            await d.files.write(`${r2 < 0.5 ? "" : "Folder/"}${name}.md`, `${token}\n`);
            written.tokens.add(token);
            break;
          case "diskMove": {
            if (!path) break;
            written.names.add(name);
            await d.files.move(path, `${r2 < 0.5 ? "" : "Folder/"}${name}.md`);
            break;
          }
          case "diskDelete": {
            const text = path ? await d.files.readText(path) : null;
            if (!doc || !path || text === null || r2 > 0.5) break;
            const stayed = (await d.files.stat(path.slice(0, -3)))?.kind === "dir";
            await d.files.remove(path);
            // What only that file held goes with it.
            const shared = d.client.has(doc.id) ? pageFile(d.client, doc.id).text : "";
            for (const t of written.tokens) {
              if (holds(text, t) && !holds(shared, t)) written.tokens.delete(t);
            }
            written.deleted.push({ by: d, id: doc.id, text, stayed });
            break;
          }
          case "toggle":
            if (online.delete(d)) d.offline();
            else {
              online.add(d);
              d.online();
            }
            break;
          case "restart": {
            const killed = r2 < 0.5;
            await d.stop({ killed });
            if (path && r3 < 0.5 && (await d.edit(path, (text) => `${text}\n${token}\n`))) {
              written.tokens.add(token);
            }
            await d.start();
            if (killed) await forgetUnstored(d, devices, written);
            if (online.has(d)) d.online();
            break;
          }
          case "pause":
            await sleep(Math.floor(r1 * 40));
            break;
        }
      } catch (error) {
        // The document went away, or into its own subtree: the operation is refused.
        if (!isLydieError(error)) problems.push(`step ${i} ${action} on ${d.name}: ${error}`);
      }
      if (wait) await sleep(wait);
    }
    for (const d of devices) if (!online.has(d)) d.online();
    await quiesce(relay, devices, settle);
    problems.push(...(await check(devices, written)));
  } catch (error) {
    problems.push(`stopped: ${error instanceof Error ? error.stack : String(error)}`);
  } finally {
    if (options.log && problems.length) {
      for (const d of devices) console.log(d.name, await d.folder(), d.errors);
    }
    for (const d of devices) await d.close().catch(() => {});
    cleanup();
  }
  const conflicts = devices.reduce((n, d) => n + d.conflicts.length, 0);
  return { seed, problems, actions, conflicts, ms: performance.now() - started };
}

// An edit read from a file that was then deleted is gone if the app was killed before storing it.
async function forgetUnstored(d: Device, devices: readonly Device[], written: Written) {
  const folder = Object.values(await d.folder());
  for (const { by, id, text } of written.deleted) {
    if (by !== d) continue;
    const pages = devices.flatMap((x) => (x.client.has(id) ? pageFile(x.client, id).text : []));
    for (const t of written.tokens) {
      if (holds(text, t) && ![...pages, ...folder].some((has) => holds(has, t))) {
        written.tokens.delete(t);
      }
    }
  }
}

async function check(devices: readonly Device[], written: Written): Promise<string[]> {
  const problems: string[] = [];
  const folders = await Promise.all(devices.map((d) => d.folder()));
  const inTrash = (path: string) => path.startsWith(".trash/");
  const first = folders[0]!;
  // The trash is each device's own: the same notes, where they were on that device. A `.base` in
  // it names the folder it was in.
  const trash = (folder: Record<string, string>) =>
    JSON.stringify(
      Object.entries(folder)
        .filter(([path]) => inTrash(path) && path.endsWith(".md"))
        .map(([, text]) => text)
        .sort(),
    );
  const order = async (d: Device) =>
    (await d.vault.store.listTree(d.vault.workspaceId))
      .map((t) => `${"  ".repeat(t.depth)}${t.title} (${t.sortKey})`)
      .join("\n");
  const firstOrder = await order(devices[0]!);
  for (const [i, d] of devices.entries()) {
    const folder = folders[i]!;
    for (const path of new Set([...Object.keys(first), ...Object.keys(folder)])) {
      if (inTrash(path) || first[path] === folder[path]) continue;
      problems.push(
        `${path}: a has ${JSON.stringify(first[path])}, ${d.name} has ${JSON.stringify(folder[path])}`,
      );
    }
    if (trash(first) !== trash(folder)) problems.push(`the trash of a and ${d.name} differs`);
    if ((await order(d)) !== firstOrder)
      problems.push(`the order of a and ${d.name} differs:\n${firstOrder}\n---\n${await order(d)}`);

    const copies = new Set(devices.flatMap((x) => x.conflicts.map((c) => c.conflictId)));
    const pathOfCopy = new Set([...copies].map((id) => id && d.vault.bridge.pathOf(id)));
    // A note another program deleted is trashed everywhere, except where its folder stayed, or
    // got a document before the deletion was seen (which its page says): then its text is gone.
    const removed = written.deleted.filter(
      ({ id, stayed }) => stayed || d.client.doc(id).getMap(META).has("folder"),
    );
    const texts = Object.entries(folder).filter(([path]) => path.endsWith(".md"));
    for (const token of written.tokens) {
      const found = texts.flatMap(([path, text]) =>
        (text.match(new RegExp(`\\b${token}\\b`, "g")) ?? []).map(() => path),
      );
      if (found.length === 0 && !removed.some(({ text }) => holds(text, token)))
        problems.push(`${d.name} lost ${token}`);
      const own = found.filter((path) => !pathOfCopy.has(path));
      if (own.length > 1) problems.push(`${d.name} has ${token} in ${own.join(", ")}`);
    }
    for (const [path, text] of texts) {
      for (const [, target] of text.matchAll(/\[\[([^\]]*)\]\]/g)) {
        const name = target!.split("/").at(-1)!;
        if (name.includes(".conflict-")) continue;
        if (![...written.names].some((n) => new RegExp(`^${n}( \\d+)*$`).test(name))) {
          problems.push(`${d.name}: ${path} links to ${target}, which nothing was called`);
        }
      }
    }
    for (const [row, values] of written.values) {
      const path = d.vault.bridge.pathOf(row);
      const text = path ? folder[path] : undefined;
      if (removed.some(({ id }) => id === row)) continue;
      if (text === undefined) {
        problems.push(`${d.name} has no file for row ${row}`);
        continue;
      }
      const value = readContent(text).properties.Note;
      if (typeof value !== "string" || !values.has(value)) {
        problems.push(`${d.name}: ${path} has Note ${JSON.stringify(value)}`);
      }
    }
  }
  return problems;
}
