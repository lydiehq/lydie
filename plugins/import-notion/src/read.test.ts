import { describe, expect, test } from "bun:test";

import type { AppApi } from "@lydie/plugin-api";
import { IMPORT_FILE_PREFIX } from "@lydie/plugin-api/import";
import type { ImportPage, ImportReadContext } from "@lydie/plugin-api/import";

import { enc, entries, files, HOME, ID, page } from "../test/small-export.ts";
import { MARKDOWN_EXPORT, planFromEntries } from "./read.ts";

function context(): ImportReadContext {
  // The editor's conversion is the host's (tested in @lydie/app); here the prepared HTML shows.
  const app = { editor: { fromHtml: (html: string) => html } } as unknown as AppApi;
  return { app, onProgress: () => {}, signal: new AbortController().signal };
}

describe("planFromEntries", () => {
  test("pages, collections, values, files and links", async () => {
    const plan = await planFromEntries(entries(files), context());
    const byTitle = new Map(plan.pages.map((p) => [p.title, p]));
    const get = (title: string) => byTitle.get(title) as ImportPage;

    // Parents first; siblings in the order their parent shows them.
    expect(plan.pages.map((p) => p.title)).toEqual([
      "Home",
      "Tasks",
      "Ship",
      "Write",
      "Plan",
      "Projects",
      "Lydie",
    ]);
    expect(get("Home").parentId).toBeNull();
    expect(get("Tasks").parentId).toBe(get("Home").id);
    expect(get("Write").parentId).toBe(get("Tasks").id);
    expect(get("Home").properties).toEqual({ icon: "🏠" });

    const home = get("Home").markdown;
    expect(home).toContain(`data-target="lydie-import:${get("Plan").id}"`);
    expect(home).toContain(`data-target="lydie-import:${get("Tasks").id}.base"`);
    const cat = plan.files.find((f) => f.name === "cat.jpg")!;
    expect(cat).toMatchObject({ contentType: "image/jpeg", pageId: get("Home").id });
    expect(home).toContain(`data-target="${IMPORT_FILE_PREFIX}${cat.id}"`);

    // The inline database: its columns from the table on Home, types from its rows.
    const tasks = get("Tasks").database!;
    expect(tasks.titleName).toBe("Task");
    const props = new Map(tasks.properties.map((p) => [p.name, p]));
    expect([...props.keys()]).toEqual(["Status", "Points", "Project", "Due", "Score", "Spec"]);
    expect(props.get("Status")).toMatchObject({ type: "status" });
    expect(props.get("Status")!.config!.options).toEqual([
      { name: "Not started", color: "gray", group: "todo" },
      { name: "Done", color: "green", group: "complete" },
    ]);
    expect(props.get("Points")!.type).toBe("number");
    expect(props.get("Project")!.type).toBe("relation");
    expect(props.get("Project")!.config!.relation!.databaseId).toBe(get("Projects").id);
    expect(props.get("Due")).toMatchObject({ type: "date", config: { includeTime: true } });
    expect(props.get("Score")!.type).toBe("number");
    expect(props.get("Spec")!.type).toBe("files");

    const spec = plan.files.find((f) => f.name === "spec.pdf")!;
    const value = (row: string, name: string) => get(row).values?.[props.get(name)!.id];
    expect(value("Write", "Status")).toBe("Done");
    expect(value("Write", "Project")).toEqual([get("Lydie").id]);
    expect(value("Write", "Due")).toBe("2026-11-12T15:00");
    expect(value("Write", "Score")).toBe(42);
    expect(value("Write", "Spec")).toEqual([`${IMPORT_FILE_PREFIX}${spec.id}`]);
    expect(spec.pageId).toBe(get("Write").id);
    expect(value("Ship", "Status")).toBe("Not started");
    expect(value("Ship", "Points")).toBeUndefined();

    const projects = get("Projects").database!;
    expect(projects.titleName).toBe("Name");
    expect(projects.properties.map((p) => [p.name, p.type])).toEqual([["Tags", "multiSelect"]]);
    expect(get("Lydie").values?.[projects.properties[0]!.id]).toEqual(["app", "writing"]);

    expect(plan.warnings).toEqual([
      {
        source: "Tasks",
        message:
          "“Score” is a formula in Notion. Its results were imported as values; the formula itself was not.",
      },
    ]);
    // Databases' CSV copies and the export's index are not files to upload.
    expect(plan.files.map((f) => f.name).sort()).toEqual(["cat.jpg", "spec.pdf"]);
  });

  test("inline databases with no rows, or rows with nothing but a title, are collections", async () => {
    const reading = `${HOME}/Reading 88888888888888888888888888888888`;
    const th = (type: string, name: string) =>
      `<th><span class="icon property-icon"><svg class="types${type}"></svg></span>${name}</th>`;
    const plan = await planFromEntries(
      entries({
        [`${HOME}.html`]: page(
          "Home",
          `<div class="page-body"><div class="collection-content"><h4 class="collection-title">Ideas</h4><table class="collection-content"><thead><tr>${th("Title", "Idea")}${th("Select", "Kind")}${th("Date", "When")}</tr></thead><tbody></tbody></table></div><div class="collection-content"><h4 class="collection-title">Reading</h4><table class="collection-content"><thead><tr>${th("Title", "Name")}</tr></thead><tbody><tr><td class="cell-title"><a href="${enc(`${reading}/Dune 99999999999999999999999999999999.html`)}">Dune</a></td></tr></tbody></table></div></div>`,
        ),
        // A row of a database with no property but its title has no property table.
        [`${reading}/Dune 99999999999999999999999999999999.html`]: page(
          "Dune",
          '<div class="page-body"><p>Spice.</p></div>',
        ),
      }),
      context(),
    );
    const get = (title: string) => plan.pages.find((p) => p.title === title)!;
    const home = get("Home");
    const ideas = get("Ideas");
    expect(ideas.parentId).toBe(home.id);
    expect(ideas.database).toEqual({
      titleName: "Idea",
      properties: [
        expect.objectContaining({ name: "Kind", type: "select" }),
        expect.objectContaining({ name: "When", type: "date" }),
      ],
    });
    expect(get("Reading").database).toEqual({ titleName: "Name", properties: [] });
    expect(get("Dune").parentId).toBe(get("Reading").id);
    expect(home.markdown).toContain(`data-target="lydie-import:${ideas.id}.base"`);
    expect(home.markdown).toContain(`data-target="lydie-import:${get("Reading").id}.base"`);
    expect(home.markdown).not.toContain("<table");
    expect(plan.warnings).toEqual([]);
  });

  test("a Markdown & CSV export asks for HTML", async () => {
    const markdown = entries({ [`Home ${ID.home}.md`]: "# Home", [`Tasks ${ID.tasks}.csv`]: "" });
    await expect(planFromEntries(markdown, context())).rejects.toThrow(MARKDOWN_EXPORT);
  });

  test("a single teamspace folder is not a page of its own", async () => {
    const nested = Object.fromEntries(
      Object.entries(files).map(([path, content]) => [`Private & Shared/${path}`, content]),
    );
    const plan = await planFromEntries(entries(nested), context());
    expect(plan.pages.find((p) => p.title === "Private & Shared")).toBeUndefined();
    expect(plan.pages.filter((p) => p.parentId === null).map((p) => p.title)).toEqual([
      "Home",
      "Projects",
    ]);
  });
});
