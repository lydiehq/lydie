import { describe, expect, it } from "bun:test";

import { CAPTURE_TYPES } from "@lydie/contract";

import { appendTo, captureLine } from "./handlers/inbox.ts";
import { createMemoryPorts } from "./memory/index.ts";
import { createRuntime } from "./runtime.ts";

const WS = "01JWORKSPACE0000000000000A";

function setup(scopes?: Parameters<typeof createRuntime>[0]["scopes"]) {
  const ports = createMemoryPorts();
  return {
    ports,
    runtime: createRuntime({
      ...ports,
      actor: { type: "user", id: "u" },
      ...(scopes ? { scopes } : {}),
    }),
  };
}

describe("inbox.capture (LYD-385)", () => {
  it("formats a capture as a list item, extra lines indented", () => {
    expect(captureLine("Call Sam\nabout the plan", "09:07")).toBe(
      "- 09:07 Call Sam\n  about the plan",
    );
    expect(captureLine("No time")).toBe("- No time");
    expect(appendTo("", "- a")).toBe("- a\n");
    expect(appendTo("# Day\n\nSome text\n", "- a")).toBe("# Day\n\nSome text\n\n- a\n");
    expect(appendTo("- 09:00 first\n", "- b")).toBe("- 09:00 first\n- b\n");
  });

  it("of several pages with the name, takes the first the caller may edit", async () => {
    const { ports } = setup();
    const readable = new Set<string>();
    const db: typeof ports.db = {
      read: (fn) => ports.db.read(fn),
      write: (fn) =>
        ports.db.write((tx) => {
          const editable = async (ids: readonly string[]) =>
            new Set(ids.filter((id) => !readable.has(id)));
          return fn({ ...tx, docs: { ...tx.docs, editable } });
        }),
    };
    const runtime = createRuntime({ ...ports, db, actor: { type: "user", id: "u" } });
    const theirs = await runtime.ops.doc.create({ workspaceId: WS, title: "Inbox" });
    const mine = await runtime.ops.doc.create({ workspaceId: WS, title: "inbox" });
    const capture = () => runtime.ops.inbox.capture({ workspaceId: WS, markdown: "x" });
    expect((await capture()).inboxId).toBe(theirs.id);
    readable.add(theirs.id);
    expect((await capture()).inboxId).toBe(mine.id);
    // None to edit: the first, whose refusal says why.
    readable.add(mine.id);
    expect((await capture()).inboxId).toBe(theirs.id);
  });

  describe("sent again with the id it had (LYD-709)", () => {
    const id = "01973200-0000-7000-8000-0000000000aa";
    const clip = { workspaceId: WS, markdown: "Text", title: "Soup", type: "recipe", id } as const;

    it("answers with the page it made, wherever that is now", async () => {
      const { ports, runtime } = setup();
      const first = await runtime.ops.inbox.capture(clip);
      expect(first).toMatchObject({ documentId: id, created: true });
      const rows = structuredClone(ports.state.docs);
      expect(await runtime.ops.inbox.capture({ ...clip, markdown: "Other" })).toEqual(first);
      expect(ports.state.docs).toEqual(rows);
      await runtime.ops.doc.delete({ id });
      expect(await runtime.ops.inbox.capture(clip)).toEqual(first);
      expect(ports.state.docs.get(id)!.deletedAt).not.toBeNull();
    });

    it("lands in the collection that takes it, once", async () => {
      const { runtime } = setup();
      const { database } = await runtime.ops.database.create({ workspaceId: WS, title: "Recipes" });
      await runtime.ops.database.update({ id: database.id, clips: [{ type: "recipe" }] });
      const first = await runtime.ops.inbox.capture(clip);
      expect(first).toMatchObject({ documentId: id, destination: { title: "Recipes" } });
      expect(await runtime.ops.inbox.capture(clip)).toEqual(first);
    });

    it("tells inbox:write alone nothing of a page elsewhere", async () => {
      const { ports, runtime } = setup();
      const home = await runtime.ops.doc.create({ workspaceId: WS, title: "Secret" });
      await runtime.ops.doc.create({ workspaceId: WS, parentId: home.id, title: "Mine", id });
      const narrow = createRuntime({
        ...ports,
        actor: { type: "user", id: "u" },
        scopes: ["inbox:write"],
      });
      const error = await narrow.ops.inbox.capture(clip).catch((e: unknown) => e as Error);
      expect(error).toMatchObject({ code: "conflict" });
      expect(String(error)).not.toContain("Secret");
    });

    it("needs a title", async () => {
      const { runtime } = setup();
      const { title: _, ...untitled } = clip;
      await expect(runtime.ops.inbox.capture(untitled)).rejects.toThrow("needs a title");
    });
  });

  it("creates the inbox once, then appends to it", async () => {
    const { runtime } = setup();
    const first = await runtime.ops.inbox.capture({
      workspaceId: WS,
      markdown: "Buy milk",
      time: "09:00",
    });
    expect(first.created).toBe(false);
    expect(first.documentId).toBe(first.inboxId);
    const second = await runtime.ops.inbox.capture({
      workspaceId: WS,
      markdown: "Read this",
      url: "https://example.com/a",
    });
    expect(second.inboxId).toBe(first.inboxId);
    const inbox = await runtime.ops.doc.get({ id: first.inboxId });
    expect(inbox.document).toMatchObject({ title: "Inbox", parentId: null });
    expect(inbox.body?.markdown).toBe("- 09:00 Buy milk\n- Read this https://example.com/a\n");
  });

  it("finds an existing inbox by title, whatever its case", async () => {
    const { runtime } = setup();
    const existing = await runtime.ops.doc.create({ workspaceId: WS, title: "inbox" });
    const result = await runtime.ops.inbox.capture({ workspaceId: WS, markdown: "x" });
    expect(result.inboxId).toBe(existing.id);
  });

  it("a titled capture is a page in the inbox with its link, type and properties", async () => {
    const { runtime } = setup();
    const result = await runtime.ops.inbox.capture({
      workspaceId: WS,
      markdown: "# Heading\n\nClipped text.",
      title: "An article",
      url: "https://example.com/article",
      type: "article",
      properties: { Site: "example.com", Author: "Sam", Link: "ignored" },
    });
    expect(result.created).toBe(true);
    const page = await runtime.ops.doc.get({ id: result.documentId });
    expect(page.document).toMatchObject({
      title: "An article",
      parentId: result.inboxId,
      properties: {
        Link: "https://example.com/article",
        Type: "article",
        Site: "example.com",
        Author: "Sam",
      },
    });
    expect(page.body?.markdown).toBe("# Heading\n\nClipped text.\n");
  });

  it("the first titled capture makes the inbox a collection, keeping its text", async () => {
    const { runtime } = setup();
    const note = await runtime.ops.inbox.capture({ workspaceId: WS, markdown: "Buy milk" });
    const plain = await runtime.ops.database.list({ workspaceId: WS });
    expect(plain.databases.map((d) => d.id)).not.toContain(note.inboxId);

    await runtime.ops.inbox.capture({ workspaceId: WS, markdown: "x", title: "A" });
    const def = await runtime.ops.database.get({ id: note.inboxId });
    expect(def.properties.map((p) => [p.name, p.type])).toEqual([
      ["Name", "title"],
      ["Link", "url"],
      ["Type", "select"],
      ["Site", "text"],
      ["Captured", "createdTime"],
    ]);
    expect(
      def.properties.find((p) => p.name === "Type")?.config.options?.map((o) => o.name),
    ).toEqual(["article", "selection", "bookmark", "recipe", "video", "post"]);
    expect(def.views.map((v) => v.type)).toEqual(["list"]);
    const inbox = await runtime.ops.doc.get({ id: note.inboxId });
    expect(inbox.body?.markdown).toBe("- Buy milk\n");

    // Later captures leave the schema alone.
    await runtime.ops.inbox.capture({ workspaceId: WS, markdown: "y", title: "B" });
    expect((await runtime.ops.database.get({ id: note.inboxId })).properties).toHaveLength(5);
    const rows = await runtime.ops.doc.listTree({ workspaceId: WS });
    expect(rows.entries.filter((e) => e.parentId === note.inboxId)).toHaveLength(2);
  });

  it("an inbox turned back into a page stays a page", async () => {
    const { runtime } = setup();
    const first = await runtime.ops.inbox.capture({ workspaceId: WS, markdown: "x", title: "A" });
    await runtime.ops.database.delete({ id: first.inboxId });
    const second = await runtime.ops.inbox.capture({ workspaceId: WS, markdown: "y", title: "B" });
    expect(second.inboxId).toBe(first.inboxId);
    const live = await runtime.ops.database.list({ workspaceId: WS });
    expect(live.databases.map((d) => d.id)).not.toContain(first.inboxId);
  });

  it("needs only inbox:write, which docs:write covers; docs:read alone is refused", async () => {
    const capture = { workspaceId: WS, markdown: "x", title: "A page" };
    expect((await setup(["inbox:write"]).runtime.ops.inbox.capture(capture)).created).toBe(true);
    expect((await setup(["docs:write"]).runtime.ops.inbox.capture(capture)).created).toBe(true);
    const readOnly = setup(["docs:read"]).runtime.ops.inbox.capture(capture);
    await expect(readOnly).rejects.toThrow("requires inbox:write");
    // The narrow scope does not reach anything else.
    const narrow = setup(["inbox:write"]).runtime.ops.doc.create({ workspaceId: WS, title: "x" });
    await expect(narrow).rejects.toThrow("requires docs:write");
  });

  it("inbox:write alone adds to the inbox and changes no other page", async () => {
    const { runtime } = setup();
    const roadmap = await runtime.ops.doc.create({
      workspaceId: WS,
      title: "Roadmap",
      markdown: "Ours.",
    });
    const people = await runtime.ops.database.create({ workspaceId: WS, title: "People" });
    const sam = await runtime.ops.doc.create({
      workspaceId: WS,
      parentId: people.database.id,
      title: "Sam",
    });
    const { inboxId } = await runtime.ops.inbox.capture({
      workspaceId: WS,
      markdown: "x",
      title: "A",
    });
    for (const [name, twoWay] of [
      ["About", true],
      ["See", false],
    ] as const) {
      await runtime.ops.database.addProperty({
        databaseId: inboxId,
        name,
        type: "relation",
        config: { relation: { databaseId: people.database.id, twoWay } },
      });
    }
    const before = (await runtime.ops.doc.get({ id: sam.id })).document;

    const clipper = runtime.as({ type: "agent", app: "clipper", id: "c", onBehalfOf: "u" }, [
      "inbox:write",
    ]);
    const capture = { workspaceId: WS, markdown: "y", title: "B" };
    for (const properties of [{ About: [sam.id] }, { About: sam.id }]) {
      const refused = clipper.inbox.capture({ ...capture, properties });
      await expect(refused).rejects.toThrow("requires docs:write");
    }
    for (const title of [undefined, "B"]) {
      const refused = clipper.inbox.capture({ ...capture, title, inbox: "roadmap" });
      await expect(refused).rejects.toThrow("requires docs:write");
    }
    expect((await runtime.ops.doc.get({ id: sam.id })).document).toEqual(before);
    expect((await runtime.ops.doc.get({ id: roadmap.id })).body?.markdown).toBe("Ours.");

    // Text in it, and a relation that writes nothing elsewhere, are the inbox's own.
    const own = { About: "Sam", See: [sam.id], Author: "Ada" };
    const kept = await clipper.inbox.capture({ ...capture, inbox: "INBOX", properties: own });
    expect(kept.inboxId).toBe(inboxId);
    expect((await runtime.ops.doc.get({ id: sam.id })).document).toEqual(before);
    // With docs:write the link goes both ways.
    await runtime.ops.inbox.capture({ ...capture, properties: { About: [sam.id] } });
    expect((await runtime.ops.doc.get({ id: sam.id })).document.properties).not.toEqual(
      before.properties,
    );
  });

  it("records a titled capture's attachments on its page, with inbox:write alone", async () => {
    const { runtime, ports } = setup(["inbox:write"]);
    const files = [
      { filename: "photo-1.jpg", contentType: "image/jpeg", size: 3, sha256: "a".repeat(64) },
      { filename: "photo-2.jpg", contentType: "image/jpeg", size: 4, sha256: "b".repeat(64) },
    ];
    const result = await runtime.ops.inbox.capture({
      workspaceId: WS,
      markdown: "A caption\n\n![[photo-1.jpg]]\n![[photo-2.jpg]]",
      title: "A post",
      type: "post",
      attachments: files,
    });
    const reader = createRuntime({ ...ports, actor: { type: "user", id: "u" } });
    const { attachments } = await reader.ops.attachment.list({
      workspaceId: WS,
      documentId: result.documentId,
    });
    expect(attachments.map((a) => a.filename).sort()).toEqual(["photo-1.jpg", "photo-2.jpg"]);
    expect(attachments.every((a) => a.documentId === result.documentId)).toBe(true);
    // The narrow scope still cannot record a file on its own.
    const direct = runtime.ops.attachment.create({
      workspaceId: WS,
      documentId: null,
      ...files[0]!,
    });
    await expect(direct).rejects.toThrow("requires docs:write");
  });

  it("refuses attachments without a title, more than 20, or with the same name twice", async () => {
    const { runtime, ports } = setup();
    const file = { filename: "a.jpg", contentType: "image/jpeg", size: 1, sha256: "c".repeat(64) };
    await expect(
      runtime.ops.inbox.capture({ workspaceId: WS, markdown: "x", attachments: [file] }),
    ).rejects.toThrow("Attachments need a title");
    await expect(
      runtime.ops.inbox.capture({
        workspaceId: WS,
        markdown: "x",
        title: "T",
        attachments: [file, { ...file, filename: "A.JPG" }],
      }),
    ).rejects.toThrow("unique");
    await expect(
      runtime.ops.inbox.capture({
        workspaceId: WS,
        markdown: "x",
        title: "T",
        attachments: Array.from({ length: 21 }, (_, i) => ({ ...file, filename: `${i}.jpg` })),
      }),
    ).rejects.toThrow();
    expect(ports.state.oplog).toEqual([]);
  });

  it("adds the post option to an inbox made before it existed", async () => {
    const { runtime } = setup();
    const first = await runtime.ops.inbox.capture({ workspaceId: WS, markdown: "x", title: "A" });
    const type = (await runtime.ops.database.get({ id: first.inboxId })).properties.find(
      (p) => p.key === "Type",
    )!;
    const post = type.config.options!.find((o) => o.name === "post")!;
    // An older inbox: its Type select has no post option.
    await runtime.ops.database.deleteOption({ propertyId: type.id, optionId: post.id });

    const result = await runtime.ops.inbox.capture({
      workspaceId: WS,
      markdown: "y",
      title: "B",
      type: "post",
    });
    const after = (await runtime.ops.database.get({ id: first.inboxId })).properties.find(
      (p) => p.key === "Type",
    )!;
    expect(after.config.options!.filter((o) => o.name === "post")).toMatchObject([
      { color: "pink" },
    ]);
    const page = await runtime.ops.doc.get({ id: result.documentId });
    expect(page.document.properties).toMatchObject({ Type: "post" });
    // The next capture leaves the options alone.
    await runtime.ops.inbox.capture({ workspaceId: WS, markdown: "z", title: "C", type: "post" });
    const again = (await runtime.ops.database.get({ id: first.inboxId })).properties.find(
      (p) => p.key === "Type",
    )!;
    expect(again.config.options).toHaveLength(CAPTURE_TYPES.length);
  });

  it("logs its steps for replay, with the ids it minted, and undoes as one", async () => {
    const { runtime, ports } = setup();
    const result = await runtime.ops.inbox.capture({ workspaceId: WS, markdown: "x", title: "P" });
    const logged = ports.state.oplog;
    expect(logged.map((entry) => entry.operation)).toEqual([
      "doc.create",
      "database.create",
      "database.addProperty",
      "database.addProperty",
      "database.addProperty",
      "database.addProperty",
      "doc.create",
    ]);
    const ids = logged.map((entry) => entry.input as { id?: string; documentId?: string });
    expect(ids[0]?.id).toBe(result.inboxId);
    expect(ids[1]?.documentId).toBe(result.inboxId);
    expect(ids[6]?.id).toBe(result.documentId);
    // Every step replays with the ids it minted (the properties', the options').
    for (const entry of logged.slice(2, 6))
      expect((entry.input as { id?: string }).id).toBeString();
    expect(await runtime.history.undo()).toBe(true);
    const { entries } = await runtime.ops.doc.listTree({ workspaceId: WS });
    expect(entries).toEqual([]);
  });

  it("adds a type's option to an inbox made before that type existed", async () => {
    const { runtime } = setup();
    const first = await runtime.ops.inbox.capture({ workspaceId: WS, markdown: "x", title: "A" });
    const typeOf = async () =>
      (await runtime.ops.database.get({ id: first.inboxId })).properties.find(
        (p) => p.name === "Type",
      )!;
    const type = await typeOf();
    const video = type.config.options!.find((o) => o.name === "video")!;
    await runtime.ops.database.deleteOption({ propertyId: type.id, optionId: video.id });
    expect((await typeOf()).config.options?.map((o) => o.name)).not.toContain("video");

    const capture = { workspaceId: WS, markdown: "x", title: "A video", type: "video" as const };
    const result = await runtime.ops.inbox.capture(capture);
    const options = (await typeOf()).config.options!;
    expect(options.filter((o) => o.name === "video")).toEqual([
      { id: expect.any(String), name: "video", color: "red" },
    ]);
    const page = await runtime.ops.doc.get({ id: result.documentId });
    expect(page.document.properties.Type).toBe("video");

    await runtime.ops.inbox.capture(capture);
    expect((await typeOf()).config.options).toEqual(options);
  });

  it("undoing the capture that added a type's option leaves the options alone", async () => {
    const { runtime } = setup();
    const first = await runtime.ops.inbox.capture({ workspaceId: WS, markdown: "x", title: "A" });
    const typeOf = async () =>
      (await runtime.ops.database.get({ id: first.inboxId })).properties.find(
        (p) => p.name === "Type",
      )!;
    const names = async () => (await typeOf()).config.options!.map((o) => o.name);
    const type = await typeOf();
    const video = type.config.options!.find((o) => o.name === "video")!;
    await runtime.ops.database.deleteOption({ propertyId: type.id, optionId: video.id });

    const capture = { workspaceId: WS, markdown: "x", title: "A video", type: "video" as const };
    const undone = await runtime.ops.inbox.capture(capture);
    await runtime.execute(
      "database.addOption",
      { propertyId: type.id, option: { name: "podcast", color: "green" } },
      { history: false },
    );
    expect(await runtime.history.undo()).toBe(true);
    const page = await runtime.ops.doc.get({ id: undone.documentId });
    expect(page.document.deletedAt).not.toBeNull();
    expect(await names()).toContain("podcast");

    await runtime.ops.inbox.capture(capture);
    expect((await names()).filter((name) => name === "video")).toHaveLength(1);
    expect(await names()).toContain("podcast");
  });

  it("refuses property values past the capture's limits, writing nothing", async () => {
    const { runtime, ports } = setup();
    const capture = (properties: Record<string, string | string[]>) =>
      runtime.ops.inbox.capture({ workspaceId: WS, markdown: "x", title: "A", properties });
    await expect(capture({ Site: "x".repeat(2001) })).rejects.toThrow("2,000 characters");
    await expect(capture({ Tags: ["x".repeat(2001)] })).rejects.toThrow("2,000 characters");
    await expect(capture({ Tags: Array(51).fill("x") })).rejects.toThrow("50 items");
    await expect(capture({ ["k".repeat(101)]: "x" })).rejects.toThrow("100 characters");
    expect(ports.state.oplog).toEqual([]);
    const largest = { ["k".repeat(100)]: "x".repeat(2000), Tags: Array(50).fill("x") };
    expect((await capture(largest)).created).toBe(true);
  });

  it("a capture with a type still saves when the inbox has no Type property", async () => {
    const { runtime } = setup();
    const first = await runtime.ops.inbox.capture({ workspaceId: WS, markdown: "x", title: "A" });
    const def = await runtime.ops.database.get({ id: first.inboxId });
    await runtime.ops.database.deleteProperty({
      id: def.properties.find((p) => p.name === "Type")!.id,
    });
    const result = await runtime.ops.inbox.capture({
      workspaceId: WS,
      markdown: "x",
      title: "B",
      type: "video",
    });
    expect((await runtime.ops.doc.get({ id: result.documentId })).document.properties.Type).toBe(
      "video",
    );
  });
});

describe("clips that land in a collection", () => {
  const recipe = {
    workspaceId: WS,
    markdown: "- [ ] 200 g dal",
    title: "Dal",
    url: "https://example.com/dal",
    type: "recipe" as const,
    properties: { Site: "example.com", Servings: "4", "Total time": "45 min", Calories: 320 },
  };

  async function recipes(runtime: ReturnType<typeof setup>["runtime"], title = "Recipes") {
    const { database } = await runtime.ops.database.create({ workspaceId: WS, title });
    const { properties } = await runtime.ops.database.changeSchema({
      databaseId: database.id,
      add: [
        { name: "Link", type: "url" },
        { name: "Portions", type: "number" },
        { name: "total TIME", type: "text" },
        { name: "Calories", type: "date" },
        { name: "No", type: "uniqueId" },
      ],
    });
    const id = (name: string) => properties.find((p) => p.name === name)!.id;
    return { id: database.id, property: id };
  }

  it("go there once it takes their type, filling the properties their fields match", async () => {
    const { runtime } = setup(["docs:read", "docs:write"]);
    const { id, property } = await recipes(runtime);
    await runtime.ops.database.update({
      id,
      clips: [{ type: "recipe", fields: { Servings: property("Portions"), Site: null } }],
    });
    const saved = await runtime.ops.inbox.capture(recipe);
    expect(saved).toMatchObject({
      inboxId: id,
      created: true,
      destination: { id, title: "Recipes" },
    });
    const page = await runtime.ops.doc.get({ id: saved.documentId });
    expect(page.document.parentId).toBe(id);
    expect(page.body?.markdown).toBe("- [ ] 200 g dal\n");
    // Link by name, Portions as chosen, "total TIME" whatever its case; Site was left out; a
    // value the property cannot hold stays under its own name; the type is the collection.
    expect(page.document.properties).toEqual({
      Link: "https://example.com/dal",
      Portions: 4,
      "total TIME": "45 min",
      Calories: 320,
      No: 1,
    });
    // No inbox was made for it.
    const tree = await runtime.ops.doc.listTree({ workspaceId: WS });
    expect(tree.entries.filter((e) => e.parentId === null).map((e) => e.title)).toEqual([
      "Recipes",
    ]);
  });

  it("stay in the inbox when asked, without a type, or when another inbox is named", async () => {
    const { runtime } = setup();
    const { id } = await recipes(runtime);
    await runtime.ops.database.update({ id, clips: [{ type: "recipe" }] });
    for (const capture of [
      { ...recipe, route: false },
      { ...recipe, type: "article" as const },
      { ...recipe, inbox: "Later" },
      { workspaceId: WS, markdown: "untitled", type: "recipe" as const },
    ]) {
      const saved = await runtime.ops.inbox.capture(capture);
      expect(saved.inboxId).not.toBe(id);
      expect(saved.destination?.title).toBe("inbox" in capture ? "Later" : "Inbox");
    }
  });

  it("go to the older of two collections, and to neither once in the trash", async () => {
    const { runtime } = setup();
    const first = await recipes(runtime);
    const second = await recipes(runtime, "More recipes");
    await runtime.ops.database.update({ id: second.id, clips: [{ type: "recipe" }] });
    await runtime.ops.database.update({
      id: first.id,
      clips: [{ type: "recipe" }, { type: "video" }],
    });
    expect((await runtime.ops.inbox.destinations({ workspaceId: WS })).destinations).toEqual([
      { type: "recipe", id: first.id, title: "Recipes" },
      { type: "video", id: first.id, title: "Recipes" },
    ]);
    expect((await runtime.ops.inbox.capture(recipe)).inboxId).toBe(first.id);
    await runtime.ops.doc.delete({ id: first.id });
    expect((await runtime.ops.inbox.capture(recipe)).inboxId).toBe(second.id);
    await runtime.ops.database.update({ id: second.id, clips: null });
    expect((await runtime.ops.inbox.destinations({ workspaceId: WS })).destinations).toEqual([]);
    expect((await runtime.ops.inbox.capture(recipe)).destination?.title).toBe("Inbox");
  });

  it("are undone as one, and the setting with its own undo", async () => {
    const { runtime } = setup();
    const { id } = await recipes(runtime);
    await runtime.ops.database.update({ id, clips: [{ type: "recipe" }] });
    expect(await runtime.history.undo()).toBe(true);
    expect((await runtime.ops.database.get({ id })).database.config.clips).toBeUndefined();
    expect(await runtime.history.redo()).toBe(true);
    const saved = await runtime.ops.inbox.capture(recipe);
    expect(await runtime.history.undo()).toBe(true);
    expect((await runtime.ops.doc.get({ id: saved.documentId })).document.deletedAt).not.toBeNull();
    expect((await runtime.ops.database.get({ id })).database.config.clips).toEqual([
      { type: "recipe" },
    ]);
  });

  it("with inbox:write alone, go where a collection takes them and nowhere else", async () => {
    const { runtime, ports } = setup();
    const { id } = await recipes(runtime);
    const other = await recipes(runtime, "Other");
    const link = await runtime.ops.database.addProperty({
      databaseId: id,
      name: "See",
      type: "relation",
      config: { relation: { databaseId: other.id, twoWay: true } },
    });
    const row = await runtime.ops.doc.create({ workspaceId: WS, parentId: other.id, title: "Row" });
    await runtime.ops.database.update({
      id,
      clips: [{ type: "recipe", fields: { Author: link.id } }],
    });
    const token = createRuntime({
      ...ports,
      actor: { type: "user", id: "u" },
      scopes: ["inbox:write"],
    });
    expect((await token.ops.inbox.destinations({ workspaceId: WS })).destinations).toEqual([
      { type: "recipe", id, title: "Recipes" },
    ]);
    expect((await token.ops.inbox.capture(recipe)).inboxId).toBe(id);
    for (const key of ["See", "Author"]) {
      const linking = { ...recipe, properties: { [key]: [row.id] } };
      await expect(token.ops.inbox.capture(linking)).rejects.toThrow("requires docs:write");
    }
    await expect(token.ops.inbox.capture({ ...recipe, inbox: "Other" })).rejects.toThrow(
      "requires docs:write",
    );
    expect((await token.ops.inbox.capture({ ...recipe, type: "video" })).inboxId).not.toBe(id);
    expect((await runtime.ops.doc.get({ id: row.id })).document.properties).toEqual({});
    await expect(token.ops.database.get({ id })).rejects.toThrow("docs:read");
  });

  it("go only to a collection the caller may edit", async () => {
    const { runtime, ports } = setup();
    const theirs = await recipes(runtime);
    const mine = await recipes(runtime, "My recipes");
    for (const { id } of [theirs, mine]) {
      await runtime.ops.database.update({ id, clips: [{ type: "recipe" }] });
    }
    const editableOnly = (editable: string[]) =>
      createRuntime({
        ...ports,
        actor: { type: "user", id: "u" },
        db: {
          read: (fn) =>
            ports.db.read((tx) =>
              fn({ ...tx, docs: { ...tx.docs, editable: async () => new Set(editable) } }),
            ),
          write: (fn) =>
            ports.db.write((tx) =>
              fn({ ...tx, docs: { ...tx.docs, editable: async () => new Set(editable) } }),
            ),
        },
      });
    const one = editableOnly([mine.id]);
    expect((await one.ops.inbox.destinations({ workspaceId: WS })).destinations).toEqual([
      { type: "recipe", id: mine.id, title: "My recipes" },
    ]);
    expect((await one.ops.inbox.capture(recipe)).inboxId).toBe(mine.id);
    expect((await editableOnly([]).ops.inbox.capture(recipe)).destination?.title).toBe("Inbox");
  });
});
