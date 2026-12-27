import { describe, expect, test } from "bun:test";

import type { AppApi, JSONContent } from "@lydie/plugin-api";
import { IMPORT_FILE_PREFIX } from "@lydie/plugin-api/import";
import type { ImportEntry, ImportReadContext } from "@lydie/plugin-api/import";

import { planFromEntries, rewriteAttachments } from "./read.ts";

function entries(source: Record<string, string>): ImportEntry[] {
  return Object.entries(source).map(([path, content]) => ({
    path,
    size: content.length,
    read: async () => new TextEncoder().encode(content),
    text: async () => content,
  }));
}

// The host's Markdown facilities are tested in @lydie/app; frontmatter here is "key: value" lines,
// and documents have no attachments to point elsewhere.
function context(): ImportReadContext {
  const editor = {
    splitFrontmatter(markdown: string) {
      const m = /^---\n([\s\S]*?)\n---\n/.exec(markdown);
      if (!m) return { properties: null, body: markdown };
      const properties = Object.fromEntries(
        m[1]!.split("\n").map((line) => {
          const [key, ...rest] = line.split(": ");
          return [key!, rest.join(": ")];
        }),
      );
      return { properties, body: markdown.slice(m[0].length) };
    },
    fromMarkdown: (markdown: string) => ({
      content: { type: "doc", content: [] },
      source: markdown,
    }),
    toMarkdown: (original: { source: string }) => original.source,
  };
  const app = { editor } as unknown as AppApi;
  return { app, onProgress: () => {}, signal: new AbortController().signal };
}

describe("planFromEntries", () => {
  test("a note that cannot be read is a warning; its page comes along empty", async () => {
    const [ok, tooLarge] = entries({ "Vault/A.md": "Fine.\n", "Vault/B.md": "x" });
    const failing = {
      ...tooLarge!,
      text: async () => {
        throw new Error("Vault/B.md is too large to import as a page (more than 50 MB).");
      },
    };
    const plan = await planFromEntries([ok!, failing], context(), "Markdown");
    const b = plan.pages.find((p) => p.title === "B");
    expect(b?.markdown).toBe("");
    expect(plan.pages.find((p) => p.title === "A")?.markdown).toBe("Fine.\n");
    expect(plan.warnings).toContainEqual({
      source: "B",
      message: "Could not be read: Vault/B.md is too large to import as a page (more than 50 MB).",
    });
  });

  test("folders, folder notes, frontmatter and files", async () => {
    const plan = await planFromEntries(
      entries({
        "Vault/Projects.md":
          "---\nstatus: active\nid: 01973200-0000-7000-8000-000000000000\n---\n# Projects\n",
        "Vault/Projects/Lydie.md": "Writing app.\n",
        "Vault/Journal/Journal.md": "Every day.\n",
        "Vault/Journal/2026-11-15.md": "Today.\n",
        "Vault/Inbox.md": "Stuff.\n",
        "Vault/assets/photo.png": "png",
        "Vault/Tasks.base": "views: []",
      }),
      context(),
      "Markdown",
    );
    expect(plan.rootTitle).toBe("Vault");
    const titles = plan.pages.map((p) => p.title);
    expect(titles).toEqual(["Inbox", "Journal", "2026-11-15", "Projects", "Lydie"]);
    const byTitle = new Map(plan.pages.map((p) => [p.title, p]));
    expect(byTitle.get("Projects")).toMatchObject({
      parentId: null,
      markdown: "# Projects\n",
      properties: { status: "active" },
    });
    expect(byTitle.get("Lydie")!.parentId).toBe(byTitle.get("Projects")!.id);
    expect(byTitle.get("Journal")!.markdown).toBe("Every day.\n");
    expect(plan.files.map((f) => [f.name, f.contentType, f.pageId])).toEqual([
      ["photo.png", "image/png", null],
    ]);
    expect(plan.warnings.map((w) => w.message)).toEqual([
      "1 collection (.base) file was left out: a collection is a folder of pages, and this one names no folder of the import.",
    ]);
  });

  test("a .base file makes its folder a collection, under new ids", async () => {
    const id = (n: number) => `01973200-0000-7000-8000-00000000000${n}`;
    const plan = await planFromEntries(
      entries({
        "Tasks/Tasks.base": [
          "views:",
          "  - type: table",
          "    name: All",
          "    order: [file.name, note.Project]",
          "    summaries:",
          "      note.Project: Filled",
          `    lydie: { id: ${id(1)} }`,
          "lydie:",
          `  id: ${id(2)}`,
          `  templates: [${id(3)}]`,
          "  properties:",
          `    - { id: ${id(4)}, ref: file.name, type: title }`,
          `    - { id: ${id(5)}, ref: note.Project, type: relation, relation: { databaseId: ${id(6)} } }`,
          `    - { id: ${id(7)}, ref: note.Files, type: files }`,
        ].join("\n"),
        "Tasks/Write.md":
          "---\nProject: [[Projects/Site]]\nFiles: [[attachments/spec.pdf]]\nDone: yes\n---\n",
        "Tasks/Weekly.md": `---\nid: ${id(3)}\n---\n`,
        "Projects/Projects.base": `lydie:\n  id: ${id(6)}\n`,
        "Projects/Site.md": "A site.\n",
        "Empty/Empty.base": "views: []",
        "attachments/spec.pdf": "pdf",
      }),
      context(),
      "Markdown",
    );
    expect(plan.warnings).toEqual([]);
    const page = (title: string) => plan.pages.find((p) => p.title === title)!;
    expect(page("Empty").database?.definition?.properties.map((p) => p.type)).toEqual(["title"]);
    const definition = page("Tasks").database!.definition!;
    const [title, project, files] = definition.properties;
    expect(definition.properties.map((p) => [p.name, p.type])).toEqual([
      ["Name", "title"],
      ["Project", "relation"],
      ["Files", "files"],
    ]);
    const written = new Set([1, 2, 3, 4, 5, 6, 7].map(id));
    const view = definition.views[0]!;
    for (const made of [title!.id, project!.id, files!.id, view.id]) {
      expect(written.has(made)).toBe(false);
    }
    expect(project!.config.relation?.databaseId).toBe(page("Projects").id);
    expect(definition.config.templateIds).toEqual([page("Weekly").id]);
    expect(view.config.summaries).toEqual({ [project!.id]: "Filled" });
    expect(page("Write").properties).toEqual({ Done: "yes" });
    expect(page("Write").values).toEqual({
      [project!.id]: [page("Site").id],
      [files!.id]: [`${IMPORT_FILE_PREFIX}${plan.files[0]!.id}`],
    });
  });

  test("a Lydie export's order of pages, where it is not by name", async () => {
    const plan = await planFromEntries(
      entries({
        "Export/B.md": "",
        "Export/A.md": "",
        "Export/A/2.md": "",
        "Export/A/1.md": "",
        "Export/.lydie/order.json": JSON.stringify({ "": ["B", "A"] }),
      }),
      context(),
      "Markdown",
    );
    expect(plan.pages.map((p) => p.title)).toEqual(["B", "A", "1", "2"]);
    expect(plan.files).toEqual([]);
  });

  test("no notes", async () => {
    await expect(planFromEntries(entries({ "a.png": "x" }), context(), "M")).rejects.toThrow(
      "No Markdown files",
    );
  });
});

describe("rewriteAttachments", () => {
  test("embeds and lone images of the import's files", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        { type: "embed", attrs: { target: "photo.png" } },
        { type: "embed", attrs: { target: "Other note" } },
        { type: "paragraph", content: [{ type: "image", attrs: { src: "assets/my%20cat.jpg" } }] },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "inline " },
            { type: "image", attrs: { src: "assets/my%20cat.jpg" } },
          ],
        },
      ],
    };
    const ids: Record<string, string> = { "photo.png": "f1", "assets/my cat.jpg": "f2" };
    expect(rewriteAttachments(doc, (target) => ids[target] ?? null)).toBe(true);
    expect(doc.content!.map((n) => n.attrs?.target ?? n.type)).toEqual([
      `${IMPORT_FILE_PREFIX}f1`,
      "Other note",
      `${IMPORT_FILE_PREFIX}f2`,
      "paragraph",
    ]);
  });
});
