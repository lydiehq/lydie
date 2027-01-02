import { afterEach, describe, expect, test } from "bun:test";

import { FolderNotEmptyError, materialise } from "../src/index.ts";
import type { FolderPeerOptions, Page } from "../src/index.ts";
import { cleanup, folderOf, newPlace } from "./device.ts";
import { idOf, join, page, settle } from "./devices.ts";
import { fuzz } from "./fuzz.ts";
import { MemoryCloud, MemoryPages, newStorage } from "./memory-cloud.ts";

const open: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const d of open.splice(0)) await d.stop();
  cleanup();
});

async function devices(pages: [string, Page][], options: Partial<FolderPeerOptions> = {}) {
  const cloud = new MemoryCloud();
  for (const [id, p] of pages) cloud.pages.set(id, p);
  const a = await join(cloud, "a", options);
  const b = await join(cloud, "b", options);
  open.push(a, b);
  await settle(a, b);
  return { cloud, a, b };
}

const body = (text: string | undefined) => text?.replace(/^---\n[\s\S]*?\n---\n/, "");

test("a workspace becomes a folder, and nothing of that is sent back", async () => {
  const { cloud, a, b } = await devices([
    page("Plan", "plan\n", { properties: { tags: ["x"], due: "2027-01-02" } }),
    page("Child", "child\n", { parent: idOf("Plan") }),
    page("Old", "old\n", { trashed: true }),
  ]);
  const folder = await a.folder();
  expect(folder).toEqual({
    "Plan.md": `---\nid: ${idOf("Plan")}\ndue: 2027-01-02\ntags:\n  - x\n---\nplan\n`,
    "Plan/Child.md": `---\nid: ${idOf("Child")}\n---\nchild\n`,
    ".trash/Old.md": `---\nid: ${idOf("Old")}\n---\nold\n`,
  });
  expect(await b.folder()).toEqual(folder);
  expect(cloud.answered).toBe(0);
});

test("only an empty folder becomes a workspace's", async () => {
  const place = newPlace("full");
  await place.files.write("Mine.md", "mine\n");
  const pages = new MemoryPages(new MemoryCloud(), "a", newStorage());
  const refused = materialise({ pages, files: place.files, workspaceId: place.workspaceId });
  await expect(refused).rejects.toBeInstanceOf(FolderNotEmptyError);
  expect(await folderOf(place.files)).toEqual({ "Mine.md": "mine\n" });
});

test("a first copy that was cut off is made again, and a file put there meanwhile becomes a page", async () => {
  const cloud = new MemoryCloud();
  for (const title of ["A", "B", "C"]) {
    const [id, made] = page(title, `${title}\n`);
    cloud.pages.set(id, made);
  }
  const d = await join(cloud, "d", {}, async (place, pages) => {
    const { write } = place.files;
    place.files.write = (path, data) =>
      path === "B.md" ? Promise.reject(new Error("killed")) : write(path, data);
    const { files, workspaceId } = place;
    await materialise({ pages, files, workspaceId }).catch(() => {});
    place.files.write = write;
    expect(Object.keys(await folderOf(files))).toContain("A.md");
    await write("Mine.md", "mine\n");
    cloud.write(idOf("A"), (p) => ({ ...p, title: "Renamed" }));
  });
  open.push(d);
  await settle(d);
  expect(Object.keys(await d.folder()).sort()).toEqual(["B.md", "C.md", "Mine.md", "Renamed.md"]);
  expect([...cloud.pages.values()].map((p) => p.title).sort()).toEqual(
    ["B", "C", "Mine", "Renamed"].sort(),
  );
});

test("text the workspace writes its own way comes back once, and is not sent again", async () => {
  const { cloud, a, b } = await devices([page("Note", "one\n")]);
  await a.edit("Note.md", (text) => `${text}\nno line end`);
  await settle(a, b);
  expect(body((await a.folder())["Note.md"])).toBe("one\n\nno line end\n");
  expect(await b.folder()).toEqual(await a.folder());
  expect(cloud.answered).toBe(1);
});

test("a file's frontmatter that the workspace cannot hold stays in it", async () => {
  const { cloud, a, b } = await devices([page("Note", "one\n")]);
  const mine = "# mine\nsize: {w: 1}\nstatus: open\n";
  await a.edit("Note.md", (text) => text.replace("---\none", `${mine}---\none`));
  await settle(a, b);
  expect((await a.folder())["Note.md"]).toBe(`---\nid: ${idOf("Note")}\n${mine}---\none\n`);
  expect(cloud.pages.get(idOf("Note"))!.properties).toEqual({ status: "open" });
  cloud.write(idOf("Note"), (p) => ({ ...p, properties: { status: "done" } }));
  await settle(a, b);
  expect((await a.folder())["Note.md"]).toContain("# mine\nsize: {w: 1}\nstatus: done\n");
});

test("edits to different words of one page are all kept, also after time offline", async () => {
  const { cloud, a, b } = await devices([page("Note", "top\n\nmiddle\n\nend\n")]);
  a.pages.disconnect();
  await a.edit("Note.md", (text) => text.replace("top", "top a"));
  await settle(a);
  await a.edit("Note.md", (text) => text.replace("end", "end a"));
  await settle(a);
  cloud.write(idOf("Note"), (p) => ({ ...p, body: p.body.replace("middle", "middle web") }));
  await b.edit("Note.md", (text) => text.replace("end\n", "end\n\nmore b\n"));
  await settle(b);
  a.pages.connect();
  await settle(a, b);
  expect(body((await a.folder())["Note.md"])).toBe("top a\n\nmiddle web\n\nend a\n\nmore b\n");
  expect(await b.folder()).toEqual(await a.folder());
  expect([...a.told.conflicts, ...b.told.conflicts]).toEqual([]);
});

test("the same words changed here and elsewhere: the page keeps the others', ours is a copy everywhere", async () => {
  const { cloud, a, b } = await devices([page("Note", "Meet at noon.\n")]);
  a.pages.disconnect();
  await a.edit("Note.md", (text) => text.replace("noon", "midnight"));
  await settle(a);
  cloud.write(idOf("Note"), (p) => ({ ...p, body: "Meet at one.\n" }));
  a.pages.connect();
  await settle(a, b);
  const folder = await a.folder();
  const copy = a.told.conflicts[0]!.conflictPath;
  expect(body(folder["Note.md"])).toBe("Meet at one.\n");
  expect(body(folder[copy])).toBe("Meet at midnight.\n");
  expect(await b.folder()).toEqual(folder);
});

test("files made, moved and deleted by another program are pages made, moved and trashed", async () => {
  const { cloud, a, b } = await devices([page("One", "one\n"), page("Two", "two\n")]);
  await a.files.write("New.md", "---\nstatus: open\n---\nnew\n");
  await a.files.move("One.md", "Folder/Renamed.md");
  await a.files.remove("Two.md");
  await settle(a, b);
  const one = cloud.pages.get(idOf("One"))!;
  expect([one.title, cloud.pages.get(one.parent!)!.title]).toEqual(["Renamed", "Folder"]);
  expect(cloud.pages.get(idOf("Two"))!.trashed).toBe(true);
  const made = [...cloud.pages.values()].find((p) => p.title === "New")!;
  expect([made.body, made.properties]).toEqual(["new\n", { status: "open" }]);
  expect(Object.keys(await a.folder()).sort()).toEqual(
    [".trash/Two.md", "Folder.md", "Folder/Renamed.md", "New.md"].sort(),
  );
  expect(await b.folder()).toEqual(await a.folder());
});

test("a program that saves the file as it read it earlier does not take back what came since", async () => {
  const { cloud, a, b } = await devices([page("Note", "top\n\nmiddle\n\nend\n")]);
  const read = (await a.files.readText("Note.md"))!;
  cloud.write(idOf("Note"), (p) => ({ ...p, body: p.body.replace("middle", "middle web") }));
  await settle(a, b);
  await a.files.write("Note.md", read.replace("end", "end agent"));
  await settle(a, b);
  expect(body((await a.folder())["Note.md"])).toBe("top\n\nmiddle web\n\nend agent\n");
  await a.files.write("Note.md", read);
  await settle(a, b);
  expect(cloud.pages.get(idOf("Note"))!.body).toBe("top\n\nmiddle\n\nend\n");
});

describe("a page this person may only read", () => {
  test("an edit, a move and a deletion are put back, the text is kept here, and nothing is sent", async () => {
    const { cloud, a, b } = await devices([page("Note", "note\n"), page("Other", "other\n")]);
    cloud.setLevel("b", idOf("Note"), "view");
    await settle(a, b);
    const before = await a.folder();
    await b.edit("Note.md", (text) => text.replace("note", "outside"));
    await settle(b);
    await b.files.move("Note.md", "Other/Moved.md");
    await settle(b);
    await b.files.remove("Note.md");
    await settle(a, b);
    const { [b.told.conflicts[0]!.conflictPath]: copy, ...rest } = await b.folder();
    expect(body(copy)).toBe("outside\n");
    expect(rest).toEqual(before);
    expect(await a.folder()).toEqual(before);
    expect([b.told.conflicts.length, cloud.answered]).toEqual([1, 0]);
  });

  test("an edit made offline before it became so is refused, kept as a copy and put back", async () => {
    const { cloud, a, b } = await devices([page("Note", "note\n")]);
    b.pages.disconnect();
    await b.edit("Note.md", (text) => text.replace("note", "mine"));
    await settle(b);
    cloud.setLevel("b", idOf("Note"), "view");
    b.pages.connect();
    await settle(a, b);
    const { [b.told.conflicts[0]!.conflictPath]: copy, ...rest } = await b.folder();
    expect(body(copy)).toBe("mine\n");
    expect(rest).toEqual(await a.folder());
  });
});

test("a page taken away leaves the folder, with edits not sent as a copy, and comes back", async () => {
  const { cloud, a, b } = await devices([
    page("Note", "note\n"),
    page("Child", "child\n", { parent: idOf("Note") }),
  ]);
  b.pages.disconnect();
  await b.edit("Note.md", (text) => text.replace("note", "on the train"));
  await settle(b);
  cloud.setLevel("b", idOf("Note"), "none");
  b.pages.connect();
  await settle(a, b);
  const folder = await b.folder();
  expect(Object.keys(folder).sort()).toEqual(
    [".trash/Note.md", "Child.md", b.told.conflicts[0]!.conflictPath].sort(),
  );
  expect(body(folder[b.told.conflicts[0]!.conflictPath])).toBe("on the train\n");
  cloud.setLevel("b", idOf("Note"), "edit");
  await settle(a, b);
  expect(await b.folder()).toMatchObject(await a.folder());
});

test("many files gone at once are not deleted in the workspace before someone says so", async () => {
  const pages = Array.from({ length: 6 }, (_, i) => page(`N${i}`, `n${i}\n`));
  const { cloud, a, b } = await devices(pages, { deletesAtOnce: 3 });
  const before = await a.folder();
  const removeAll = async () => {
    for (const path of Object.keys(before)) await a.files.remove(path);
    await settle(a, b);
  };
  await removeAll();
  expect([...cloud.pages.values()].filter((p) => p.trashed)).toEqual([]);
  expect(a.told.asked.at(-1)).toHaveLength(6);
  a.peer.answerDeletes("restore");
  await settle(a, b);
  expect(await a.folder()).toEqual(before);
  await removeAll();
  a.peer.answerDeletes("delete");
  await settle(a, b);
  expect([...cloud.pages.values()].every((p) => p.trashed)).toBe(true);
});

test.each([false, true])(
  "a device that stops and starts again with edits not sent and others not seen, killed: %p",
  async (killed) => {
    const { cloud, a, b } = await devices([
      page("Both", "top\n\nmiddle\n\nend\n"),
      page("Here", "here\n"),
      page("Gone", "gone\n"),
    ]);
    b.pages.disconnect();
    await b.edit("Both.md", (text) => text.replace("top", "top b"));
    await b.files.write("New.md", "new\n");
    if (!killed) await settle(b);
    await b.stop({ killed });
    await a.edit("Both.md", (text) => text.replace("end", "end a"));
    cloud.write(idOf("Here"), (p) => ({ ...p, title: "There" }));
    cloud.write(idOf("Gone"), (p) => ({ ...p, trashed: true }));
    await settle(a);
    await b.edit("Both.md", (text) => text.replace("middle", "middle b"));
    await b.files.write("Outside.md", "outside\n");
    await b.start();
    await settle(a, b);
    const folder = await a.folder();
    expect(body(folder["Both.md"])).toBe("top b\n\nmiddle b\n\nend a\n");
    expect(Object.keys(folder).sort()).toEqual(
      [".trash/Gone.md", "Both.md", "New.md", "Outside.md", "There.md"].sort(),
    );
    expect(await b.folder()).toEqual(folder);
    expect([...a.told.conflicts, ...b.told.conflicts]).toEqual([]);
  },
);

describe("three computers, programs, people and time offline end with one folder and nothing lost", () => {
  test.each([1, 2, 3, 4, 5, 6])("seed %i", async (seed) => {
    expect((await fuzz(seed, 60)).problems).toEqual([]);
  });
});
