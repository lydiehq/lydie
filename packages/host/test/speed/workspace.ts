// Workspaces of three sizes to measure on, made once through real operations and kept as SQLite files.
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createRuntime } from "@lydie/runtime";
import { queries } from "@lydie/store";
import type { Store } from "@lydie/store";

import { deterministicPorts, seedWorkspace } from "../../../../scripts/seed/seed.ts";
import { createRandom, sentence } from "../../../../scripts/seed/text.ts";
import {
  asSynced,
  emptyQueues,
  insertSynced,
  openInProcessStore,
  placeInSpaces,
} from "../../../store/test/native.ts";

export const SIZES = {
  small: { notes: 200, rows: 60, projects: 20, databases: 3, comments: 40, trashed: 10 },
  daily: { notes: 5_000, rows: 3_000, projects: 200, databases: 20, comments: 2_000, trashed: 60 },
  // The largest collection stays as it is, so what differs from "daily" is the workspace around it.
  large: {
    notes: 50_000,
    rows: 3_000,
    projects: 200,
    databases: 20,
    comments: 2_000,
    trashed: 300,
  },
} as const;
export type Size = keyof typeof SIZES;

export const WORKSPACE = "0192f000-0000-7000-8000-000000000001";
// One of the people the seed gives rows to.
export const ME = "ana";
export const TEAM = "0192f000-0000-7000-8000-0000000000a1";
const DESIGN = "0192f000-0000-7000-8000-0000000000a2";

export type Seeded = {
  tasks: string;
  views: Record<string, string>;
  properties: Record<string, string>;
  rows: string[];
  notes: string[];
  folders: string[];
  // The page at the end of the deepest path.
  deep: string;
  // The page with the most comments.
  discussed: string;
  hub: string;
};

const CACHE =
  process.env.LYDIE_SPEED_CACHE ??
  join(homedir(), process.platform === "darwin" ? "Library/Caches" : ".cache", "lydie-speed");

// Made ids are of January: nothing here is old.
export const KEEP_ALL = {
  historyRetention: { days: 100_000 },
  activityRetentionDays: 100_000,
  maintenanceDelayMs: 2 ** 31 - 1,
};

function versionOfSeed(): string {
  const hash = new Bun.CryptoHasher("sha256");
  for (const file of [
    "../../../../scripts/seed/seed.ts",
    "../../../../scripts/seed/text.ts",
    "./workspace.ts",
  ])
    hash.update(readFileSync(fileURLToPath(new URL(file, import.meta.url))));
  return hash.digest("hex").slice(0, 10);
}

async function make(store: Store, size: Size): Promise<Seeded> {
  const { notes, rows, projects, databases, comments, trashed } = SIZES[size];
  const made = await seedWorkspace(store, {
    workspaceId: WORKSPACE,
    notes,
    dbRows: rows,
    projectRows: projects,
    blocks: 200,
    onProgress: (done, total) => process.stderr.write(`\r${size}: ${done}/${total} pages`),
  });
  process.stderr.write("\n");
  const random = createRandom(7);
  const { ids } = deterministicPorts(99);
  const runtime = createRuntime({ ...store.ports, actor: { type: "user", id: ME }, ids });
  const change = <T>(run: Parameters<typeof runtime.transaction<T>>[1]) =>
    runtime.transaction("Seed", run, { history: false });

  // Fifteen properties: the seed makes fourteen.
  await change((ops) =>
    ops.database.addProperty({
      databaseId: made.databaseId,
      name: "ID",
      type: "uniqueId",
      config: { prefix: "TSK" },
    }),
  );
  await change(async (ops) => {
    for (let i = 2; i < databases; i++) {
      const { database } = await ops.database.create({
        workspaceId: WORKSPACE,
        title: `Collection ${i} ${random.words(1)}`,
      });
      const databaseId = database.id;
      await ops.database.addProperty({
        databaseId,
        name: "State",
        key: "state",
        type: "status",
        config: { options: [{ name: "open" }, { name: "closed" }] },
      });
      await ops.database.addProperty({ databaseId, name: "On", key: "on", type: "date" });
      await ops.database.addProperty({ databaseId, name: "Who", key: "who", type: "person" });
      for (let row = 0; row < 40; row++)
        await ops.doc.create({
          workspaceId: WORKSPACE,
          parentId: databaseId,
          title: `${random.words(3)} ${row}`,
          properties: {
            state: random.pick(["open", "closed"]),
            who: [random.pick(["ana", "ben"])],
          },
        });
    }
  });

  let deep = made.folders[0]!;
  const path: string[] = [];
  await change(async (ops) => {
    for (let depth = 1; depth <= 15; depth++) {
      path.push(deep);
      for (const name of ["Beside", "Below"])
        await ops.doc.create({
          workspaceId: WORKSPACE,
          parentId: deep,
          title: `${name} ${depth} ${random.words(1)}`,
        });
      deep = (
        await ops.doc.create({ workspaceId: WORKSPACE, parentId: deep, title: `Level ${depth}` })
      ).id;
    }
  });

  const discussed = made.notes[10]!;
  for (let start = 0; start < comments; start += 200)
    await change(async (ops) => {
      let thread = "";
      for (let i = start; i < Math.min(comments, start + 200); i++) {
        const documentId = i < comments / 10 ? discussed : random.pick(made.notes);
        const body = sentence(random, 14);
        if (i % 4 === 3 && thread) await ops.thread.reply({ threadId: thread, body });
        else thread = (await ops.thread.create({ documentId, kind: "comment", body })).id;
      }
    });
  await change(async (ops) => {
    for (const id of made.notes.slice(20, 32)) await ops.favorite.add({ documentId: id });
    for (const id of made.notes.slice(-trashed)) await ops.doc.delete({ id });
  });

  const top = await store.query(queries.children(WORKSPACE, null, { includeDeleted: true }));
  const isCollection = new Set((await store.query(queries.databases(WORKSPACE))).map((d) => d.id));
  const areas = top.filter((page) => page.title.startsWith("Area ")).map((page) => page.id);
  const design = new Set(areas.slice(14));
  const team = new Set([...areas.slice(0, 14), ...isCollection]);
  const idsOf = (keep: (id: string) => boolean) => top.map((page) => page.id).filter(keep);
  await placeInSpaces(store, [
    { roots: idsOf((id) => team.has(id)), teamspaceId: TEAM, owner: null, scope: "scope-team" },
    {
      roots: idsOf((id) => design.has(id)),
      teamspaceId: DESIGN,
      owner: null,
      scope: "scope-design",
    },
    {
      roots: idsOf((id) => !team.has(id) && !design.has(id)),
      teamspaceId: null,
      owner: ME,
      scope: "scope-ana",
    },
  ]);
  const at = "2026-01-01T00:00:00.000Z";
  const of = { workspace_id: WORKSPACE, created_at: at, updated_at: at };
  await insertSynced(store, "workspaces", [
    { id: WORKSPACE, name: "Acme", slug: "acme", created_at: at, updated_at: at },
  ]);
  await insertSynced(
    store,
    "workspace_members",
    ["ana", "ben", "chen", "dara", "eli"].map((user) => ({
      id: `member-${user}`,
      ...of,
      user_id: user,
      role: "member",
      user_name: user,
      user_email: `${user}@example.com`,
    })),
  );
  await insertSynced(store, "teamspaces", [
    { id: TEAM, ...of, name: "Acme", visibility: "open", is_default: 1 },
    { id: DESIGN, ...of, name: "Design", visibility: "open", is_default: 0 },
  ]);
  await insertSynced(
    store,
    "teamspace_members",
    [TEAM, DESIGN].map((teamspace) => ({
      id: `in-${teamspace}`,
      ...of,
      teamspace_id: teamspace,
      user_id: ME,
      role: "member",
    })),
  );
  await insertSynced(
    store,
    "access_scope_members",
    ["team", "design", "ana"].map((scope) => ({
      id: `level-${scope}`,
      workspace_id: WORKSPACE,
      scope_id: `scope-${scope}`,
      level: "full",
    })),
  );

  await store.meta.set("workspace_id", WORKSPACE);
  await store.meta.set("welcomed", "1");
  const [area, project, leaf] = made.folders.slice(4, 7);
  await store.layouts.save("mobile-tree", [...path.slice(0, 4), area, project, leaf]);
  await store.layouts.save(
    `mobile-opened:${WORKSPACE}`,
    made.notes.slice(100, 110).map((id, i) => ({ id, at: Date.parse(at) - i })),
  );
  await asSynced(store);
  return {
    tasks: made.databaseId,
    views: made.views,
    properties: made.properties,
    rows: made.rows,
    notes: made.notes,
    folders: made.folders,
    deep,
    discussed,
    hub: made.hubId,
  };
}

// A copy of the workspace to change, and what is in it.
export async function workspaceOf(
  size: Size,
): Promise<{ copy: () => string; seeded: Seeded; dispose: () => void }> {
  mkdirSync(CACHE, { recursive: true });
  const name = `${size}-${versionOfSeed()}`;
  const file = join(CACHE, `${name}.sqlite`);
  const about = join(CACHE, `${name}.json`);
  if (!existsSync(about)) {
    for (const old of readdirSync(CACHE))
      if (old.startsWith(`${size}-`)) rmSync(join(CACHE, old), { recursive: true, force: true });
    const store = await openInProcessStore(file, { mode: "synced", ...KEEP_ALL });
    const seeded = await make(store, size);
    await store.close();
    writeFileSync(about, JSON.stringify(seeded));
  }
  // Brought to this version's schema here, once, and not in what is measured.
  const store = await openInProcessStore(file, { mode: "synced", ...KEEP_ALL });
  await emptyQueues(store);
  await store.close();

  const dir = mkdtempSync(join(CACHE, "run-"));
  let copies = 0;
  return {
    seeded: JSON.parse(readFileSync(about, "utf8")) as Seeded,
    copy() {
      const path = join(dir, `${++copies}.sqlite`);
      copyFileSync(file, path, constants.COPYFILE_FICLONE);
      return path;
    },
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}
