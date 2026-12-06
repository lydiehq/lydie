// Two-way relations in a folder (lydiehq/lydie#124): whatever writes a relation value (Lydie, a file
// edited in another program while open or closed, a rebuild), both rows and both files agree.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { cleanup, fixtureVault, openTestVault } from "./test-utils.ts";
import type { Vault } from "./vault.ts";

afterEach(cleanup);

const WRITE = '---\nProject: "[[Project X]]"\n---\nDraft\n';
const REVIEW = '---\nProject:\n  - "[[Project Y]]"\n---\n';

// The issue's vault: notes name their project in frontmatter before any collection exists.
function issueFolder(): string {
  return fixtureVault({
    "Projects/Project X.md": "Notes on X\n",
    "Projects/Project Y.md": "Notes on Y\n",
    "Tasks/Write.md": WRITE,
    "Tasks/Review.md": REVIEW,
    "Tasks/Idle.md": "Nothing yet\n",
  });
}

async function makeCollections(vault: Vault) {
  const ops = vault.runtime.ops;
  const id = (path: string) => vault.bridge.idOf(path)!;
  await ops.database.create({ workspaceId: vault.workspaceId, documentId: id("Projects") });
  await ops.database.create({ workspaceId: vault.workspaceId, documentId: id("Tasks") });
  const project = await ops.database.addProperty({
    databaseId: id("Tasks"),
    name: "Project",
    type: "relation",
    key: "Project",
    reverseName: "Tasks",
    config: { relation: { databaseId: id("Projects"), twoWay: true } },
  });
  await vault.bridge.idle();
  return project;
}

function ids(vault: Vault) {
  const id = (path: string) => vault.bridge.idOf(path)!;
  return {
    x: id("Projects/Project X.md"),
    y: id("Projects/Project Y.md"),
    write: id("Tasks/Write.md"),
    review: id("Tasks/Review.md"),
    idle: id("Tasks/Idle.md"),
  };
}

async function values(vault: Vault, id: string, key: string) {
  return (await vault.store.getDoc(id, { includeBody: false }))?.document.properties[key];
}

const read = (folder: string, path: string) => readFileSync(join(folder, path), "utf8");

const list = (key: string, ...links: string[]) =>
  `${key}:\n${links.map((l) => `  - "[[${l}]]"\n`).join("")}`;

// Every Markdown file of the folder, for "nothing was rewritten".
function snapshot(folder: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".md"))
        out[relative(folder, path).replaceAll("\\", "/")] = readFileSync(path, "utf8");
    }
  };
  walk(folder);
  return out;
}

describe("a two-way relation over frontmatter written elsewhere", () => {
  test("adding it fills both sides and writes only the other side's files", async () => {
    const folder = issueFolder();
    const vault = await openTestVault(folder);
    await makeCollections(vault);
    const t = ids(vault);
    expect(await values(vault, t.write, "Project")).toEqual([t.x]);
    expect(await values(vault, t.review, "Project")).toEqual([t.y]);
    expect(await values(vault, t.x, "Tasks")).toEqual([t.write]);
    expect(await values(vault, t.y, "Tasks")).toEqual([t.review]);
    expect(read(folder, "Projects/Project X.md")).toBe(
      `---\n${list("Tasks", "Tasks/Write")}---\nNotes on X\n`,
    );
    expect(read(folder, "Projects/Project Y.md")).toBe(
      `---\n${list("Tasks", "Tasks/Review")}---\nNotes on Y\n`,
    );
    // What the person wrote stays as written.
    expect(read(folder, "Tasks/Write.md")).toBe(WRITE);
    expect(read(folder, "Tasks/Review.md")).toBe(REVIEW);

    await vault.runtime.history.undo();
    await vault.bridge.idle();
    expect(await values(vault, t.x, "Tasks")).toBeUndefined();
    expect(read(folder, "Projects/Project X.md")).toBe("Notes on X\n");
    expect(read(folder, "Tasks/Write.md")).toBe(WRITE);
  });

  test("a reopen or a rebuild finds both sides as they were and rewrites nothing", async () => {
    const folder = issueFolder();
    const vault = await openTestVault(folder);
    await makeCollections(vault);
    const t = ids(vault);
    const databasePath = vault.databasePath;
    await vault.close();
    const files = snapshot(folder);

    const reopened = await openTestVault(folder, { databasePath });
    await reopened.bridge.idle();
    expect(await values(reopened, t.x, "Tasks")).toEqual([t.write]);
    expect(snapshot(folder)).toEqual(files);
    await reopened.close();

    const rebuilt = await openTestVault(folder);
    await rebuilt.bridge.idle();
    expect(await values(rebuilt, t.write, "Project")).toEqual([t.x]);
    expect(await values(rebuilt, t.x, "Tasks")).toEqual([t.write]);
    expect(await values(rebuilt, t.y, "Tasks")).toEqual([t.review]);
    expect(snapshot(folder)).toEqual(files);
  });

  test("a pair left one-sided is repaired on the next open", async () => {
    const folder = issueFolder();
    const vault = await openTestVault(folder);
    const project = await makeCollections(vault);
    const t = ids(vault);
    // As an older version could leave it: X's side written without the task's.
    await vault.runtime.ops.database.setValues({
      databaseId: vault.bridge.idOf("Projects")!,
      rowIds: [t.x],
      set: {},
      unset: [project.config.relation!.reversePropertyId!],
      exact: true,
    });
    await vault.bridge.idle();
    expect(read(folder, "Projects/Project X.md")).toBe("Notes on X\n");
    const databasePath = vault.databasePath;
    await vault.close();

    const reopened = await openTestVault(folder, { databasePath });
    await reopened.bridge.idle();
    expect(await values(reopened, t.x, "Tasks")).toEqual([t.write]);
    expect(read(folder, "Projects/Project X.md")).toContain(list("Tasks", "Tasks/Write"));
  });
});

describe("files edited in another program", () => {
  async function edited(whileClosed: boolean, edit: (folder: string) => void, paths: string[]) {
    const folder = issueFolder();
    let vault = await openTestVault(folder);
    await makeCollections(vault);
    const t = ids(vault);
    if (whileClosed) {
      const databasePath = vault.databasePath;
      await vault.close();
      edit(folder);
      vault = await openTestVault(folder, { databasePath });
      await vault.bridge.idle();
    } else {
      edit(folder);
      await vault.bridge.rescan(paths);
    }
    return { folder, vault, t };
  }

  for (const whileClosed of [false, true]) {
    const when = whileClosed ? "while closed" : "while open";

    test(`a task's project added, changed and removed (${when})`, async () => {
      const { folder, vault, t } = await edited(
        whileClosed,
        (f) => {
          writeFileSync(
            join(f, "Tasks/Idle.md"),
            '---\nProject: "[[Project Y]]"\n---\nNothing yet\n',
          );
          writeFileSync(join(f, "Tasks/Write.md"), '---\nProject: "[[Project Y]]"\n---\nDraft\n');
          writeFileSync(join(f, "Tasks/Review.md"), "");
        },
        ["Tasks/Idle.md", "Tasks/Write.md", "Tasks/Review.md"],
      );
      expect(await values(vault, t.idle, "Project")).toEqual([t.y]);
      expect(await values(vault, t.write, "Project")).toEqual([t.y]);
      expect(await values(vault, t.review, "Project")).toBeUndefined();
      expect(await values(vault, t.x, "Tasks")).toBeUndefined();
      expect(new Set((await values(vault, t.y, "Tasks")) as string[])).toEqual(
        new Set([t.idle, t.write]),
      );
      expect(read(folder, "Projects/Project X.md")).toBe("Notes on X\n");
      const y = read(folder, "Projects/Project Y.md");
      expect(y).toContain('  - "[[Tasks/Idle]]"\n');
      expect(y).toContain('  - "[[Tasks/Write]]"\n');
      expect(y).not.toContain("Review");
      // The edited files stay as their author wrote them.
      expect(read(folder, "Tasks/Write.md")).toBe('---\nProject: "[[Project Y]]"\n---\nDraft\n');
    });

    test(`the project's list of tasks edited (${when})`, async () => {
      const { folder, vault, t } = await edited(
        whileClosed,
        (f) =>
          writeFileSync(
            join(f, "Projects/Project X.md"),
            `---\n${list("Tasks", "Idle")}---\nNotes on X\n`,
          ),
        ["Projects/Project X.md"],
      );
      expect(await values(vault, t.x, "Tasks")).toEqual([t.idle]);
      expect(await values(vault, t.idle, "Project")).toEqual([t.x]);
      expect(await values(vault, t.write, "Project")).toBeUndefined();
      expect(read(folder, "Tasks/Idle.md")).toBe(
        `---\n${list("Project", "Projects/Project X")}---\nNothing yet\n`,
      );
      expect(read(folder, "Tasks/Write.md")).toBe("Draft\n");
    });

    test(`both ends edited: a link either still lists stays (${when})`, async () => {
      const { folder, vault, t } = await edited(
        whileClosed,
        (f) => {
          writeFileSync(join(f, "Tasks/Write.md"), "Draft\n");
          writeFileSync(
            join(f, "Projects/Project X.md"),
            `---\n${list("Tasks", "Tasks/Write", "Tasks/Idle")}---\nNotes on X\n`,
          );
        },
        ["Tasks/Write.md", "Projects/Project X.md"],
      );
      expect(await values(vault, t.x, "Tasks")).toEqual([t.write, t.idle]);
      expect(await values(vault, t.write, "Project")).toEqual([t.x]);
      expect(await values(vault, t.idle, "Project")).toEqual([t.x]);
      expect(read(folder, "Tasks/Write.md")).toContain(list("Project", "Projects/Project X"));
    });

    test(`a new file with a project joins it (${when})`, async () => {
      const { folder, vault, t } = await edited(
        whileClosed,
        (f) => writeFileSync(join(f, "Tasks/Ship.md"), '---\nProject: "[[Project X]]"\n---\n'),
        ["Tasks/Ship.md"],
      );
      const ship = vault.bridge.idOf("Tasks/Ship.md")!;
      expect(await values(vault, ship, "Project")).toEqual([t.x]);
      expect(await values(vault, t.x, "Tasks")).toEqual([t.write, ship]);
      expect(read(folder, "Projects/Project X.md")).toContain(
        list("Tasks", "Tasks/Write", "Tasks/Ship"),
      );
    });
  }

  test("both ends edited: the order the files are read in does not matter", async () => {
    const { folder, vault, t } = await edited(
      false,
      (f) => {
        writeFileSync(join(f, "Tasks/Write.md"), "Draft\n");
        writeFileSync(
          join(f, "Projects/Project X.md"),
          `---\n${list("Tasks", "Tasks/Write", "Tasks/Idle")}---\nNotes on X\n`,
        );
      },
      ["Projects/Project X.md", "Tasks/Write.md"],
    );
    expect(await values(vault, t.x, "Tasks")).toEqual([t.write, t.idle]);
    expect(await values(vault, t.write, "Project")).toEqual([t.x]);
    expect(read(folder, "Tasks/Write.md")).toContain(list("Project", "Projects/Project X"));
  });

  test("an edit that leaves the relation alone rewrites no other file", async () => {
    const folder = issueFolder();
    const vault = await openTestVault(folder);
    await makeCollections(vault);
    const files = snapshot(folder);
    const edit = '---\nProject:\n  - "[[Project Y]]"\nDue: 2026-12-24\n---\nCheck it\n';
    writeFileSync(join(folder, "Tasks/Review.md"), edit);
    await vault.bridge.rescan(["Tasks/Review.md"]);
    expect(snapshot(folder)).toEqual({ ...files, "Tasks/Review.md": edit });
  });

  test("a task deleted elsewhere leaves the project's file as it is", async () => {
    const { folder, vault, t } = await edited(false, (f) => rmSync(join(f, "Tasks/Write.md")), [
      "Tasks/Write.md",
    ]);
    expect(vault.bridge.idOf("Tasks/Write.md")).toBeNull();
    expect(read(folder, "Projects/Project X.md")).toContain(list("Tasks", "Tasks/Write"));
    expect(await values(vault, t.y, "Tasks")).toEqual([t.review]);
  });

  test("a task renamed elsewhere keeps its link, written with its new path", async () => {
    const { folder, vault, t } = await edited(
      false,
      (f) => renameSync(join(f, "Tasks/Write.md"), join(f, "Tasks/Write up.md")),
      ["Tasks/Write.md", "Tasks/Write up.md"],
    );
    expect(vault.bridge.idOf("Tasks/Write up.md")).toBe(t.write);
    expect(await values(vault, t.x, "Tasks")).toEqual([t.write]);
    expect(read(folder, "Projects/Project X.md")).toContain(list("Tasks", "Tasks/Write up"));
    expect(existsSync(join(folder, "Tasks/Write.md"))).toBe(false);
  });
});

describe("in Lydie", () => {
  test("setting a task's project writes both files; renaming the project rewrites the task", async () => {
    const folder = issueFolder();
    const vault = await openTestVault(folder);
    const project = await makeCollections(vault);
    const t = ids(vault);
    const ops = vault.runtime.ops;
    await ops.database.setValues({
      databaseId: vault.bridge.idOf("Tasks")!,
      rowIds: [t.idle],
      set: { [project.id]: [t.x] },
    });
    await vault.bridge.idle();
    expect(read(folder, "Projects/Project X.md")).toContain(
      list("Tasks", "Tasks/Write", "Tasks/Idle"),
    );
    expect(read(folder, "Tasks/Idle.md")).toContain(list("Project", "Projects/Project X"));

    await ops.doc.rename({ id: t.x, title: "Project Z" });
    await vault.bridge.idle();
    expect(read(folder, "Tasks/Idle.md")).toContain(list("Project", "Projects/Project Z"));
    expect(read(folder, "Tasks/Write.md")).toContain(list("Project", "Projects/Project Z"));
    expect(await values(vault, t.x, "Tasks")).toEqual([t.write, t.idle]);
  });
});
