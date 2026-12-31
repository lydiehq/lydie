import { describe, expect, it } from "bun:test";

import { parseExpression } from "@lydie/contract";
import type { FilterNode, PropertyValue } from "@lydie/contract";
import { fromBase, toBase } from "@lydie/contract/files";

import { createMemoryPorts } from "../memory/index.ts";
import { createRuntime } from "../runtime.ts";
import { evaluate } from "./evaluate.ts";
import type { Scope } from "./evaluate.ts";

const WS = "ws1";

function setup() {
  const ports = createMemoryPorts();
  let tick = Date.parse("2026-03-01T10:00:00.000Z");
  const runtime = createRuntime({
    ...ports,
    actor: { type: "user", id: "me" },
    clock: { now: () => new Date((tick += 1000)) },
  });
  return { ports, runtime, ops: runtime.ops };
}

async function fixture() {
  const ctx = setup();
  const { ops } = ctx;
  const projects = await ops.database.create({ workspaceId: WS, title: "Projects" });
  const tasks = await ops.database.create({ workspaceId: WS, title: "Tasks" });
  const db = tasks.database.id;
  const status = await ops.database.addProperty({ databaseId: db, name: "Status", type: "status" });
  const tags = await ops.database.addProperty({
    databaseId: db,
    name: "Tags",
    type: "multiSelect",
  });
  const estimate = await ops.database.addProperty({
    databaseId: db,
    name: "Estimate",
    type: "number",
  });
  const due = await ops.database.addProperty({
    databaseId: db,
    name: "Due",
    type: "date",
    config: { range: true },
  });
  const done = await ops.database.addProperty({ databaseId: db, name: "Done", type: "checkbox" });
  const owner = await ops.database.addProperty({ databaseId: db, name: "Owner", type: "person" });
  const project = await ops.database.addProperty({
    databaseId: db,
    name: "Project",
    type: "relation",
    reverseName: "Tasks",
    config: { relation: { databaseId: projects.database.id, twoWay: true } },
  });
  const reverseId = project.config.relation!.reversePropertyId!;
  const budget = await ops.database.addProperty({
    databaseId: projects.database.id,
    name: "Budget",
    type: "number",
  });
  const atlas = await ops.database.createRow({
    databaseId: projects.database.id,
    title: "Atlas",
    values: { [budget.id]: 100 },
  });
  const boreal = await ops.database.createRow({
    databaseId: projects.database.id,
    title: "Boreal",
    values: { [budget.id]: 40 },
  });
  const row = (title: string, values: Record<string, PropertyValue>) =>
    ops.database.createRow({ databaseId: db, title, values });
  const rows = [
    await row("Write intro", {
      [status.id]: "In progress",
      [tags.id]: ["writing"],
      [estimate.id]: 3,
      [due.id]: "2026-03-02",
      [owner.id]: ["me"],
      [project.id]: [atlas.id],
    }),
    await row("review draft", {
      [status.id]: "Not started",
      [tags.id]: ["writing", "review"],
      [estimate.id]: 1,
      [due.id]: "2026-03-10/2026-03-12",
      [project.id]: [atlas.id],
    }),
    await row("Ship it", {
      [status.id]: "Done",
      [estimate.id]: 8,
      [done.id]: true,
      [owner.id]: ["ana"],
      [project.id]: [boreal.id],
    }),
    await row("Plan", { [tags.id]: ["planning"] }),
  ];
  const title = tasks.properties[0]!;
  return {
    ...ctx,
    projects,
    tasks,
    db,
    title,
    status,
    tags,
    estimate,
    due,
    done,
    owner,
    project,
    reverseId,
    budget,
    atlas,
    boreal,
    rows,
  };
}

const ids = (r: { rows: { id: string; title: string }[] }) => r.rows.map((x) => x.title);

describe("two-way relations", () => {
  it("keep both sides in step and undo as one step", async () => {
    const f = await fixture();
    const atlas = await f.ops.doc.get({ id: f.atlas.id, includeBody: false });
    const reverse = (await f.ops.database.get({ id: f.projects.database.id })).properties.find(
      (p) => p.id === f.reverseId,
    )!;
    expect(reverse).toMatchObject({ name: "Tasks", type: "relation" });
    expect(atlas.document.properties[reverse.key]).toEqual([f.rows[0]!.id, f.rows[1]!.id]);

    f.runtime.history.clear();
    await f.ops.database.setValues({
      databaseId: f.db,
      rowIds: [f.rows[0]!.id],
      set: { [f.project.id]: [f.boreal.id] },
    });
    const after = async (id: string) =>
      (await f.ops.doc.get({ id, includeBody: false })).document.properties[reverse.key];
    expect(await after(f.atlas.id)).toEqual([f.rows[1]!.id]);
    expect(await after(f.boreal.id)).toEqual([f.rows[2]!.id, f.rows[0]!.id]);
    await f.runtime.history.undo();
    expect(await after(f.atlas.id)).toEqual([f.rows[0]!.id, f.rows[1]!.id]);
    expect(await after(f.boreal.id)).toEqual([f.rows[2]!.id]);
  });
});

describe("page layouts", () => {
  it("name properties by id, follow option renames and undo", async () => {
    const f = await fixture();
    const layoutId = "01964000-0000-7000-8000-000000000001";
    const updated = await f.ops.database.update({
      id: f.db,
      pageLayouts: {
        by: "Status",
        layouts: [
          {
            id: layoutId,
            name: "Started",
            match: ["In progress"],
            pinned: ["Due", "Owner"],
            hidden: ["Owner", "Tags"],
          },
        ],
      },
    });
    expect(updated.config.pageLayouts).toEqual({
      by: f.status.id,
      layouts: [
        {
          id: layoutId,
          name: "Started",
          match: ["In progress"],
          pinned: [f.due.id, f.owner.id],
          // Pinned wins over hidden.
          hidden: [f.tags.id],
        },
      ],
    });
    const option = f.status.config.options!.find((o) => o.name === "In progress")!;
    await f.ops.database.updateOption({
      propertyId: f.status.id,
      optionId: option.id,
      name: "Doing",
    });
    const renamed = (await f.ops.database.get({ id: f.db })).database.config.pageLayouts;
    expect(renamed?.layouts[0]?.match).toEqual(["Doing"]);
    await f.runtime.history.undo();
    expect((await f.ops.database.get({ id: f.db })).database.config.pageLayouts).toEqual(
      updated.config.pageLayouts,
    );
    await f.ops.database.update({ id: f.db, pageLayouts: null });
    expect((await f.ops.database.get({ id: f.db })).database.config).not.toHaveProperty(
      "pageLayouts",
    );
    await f.runtime.history.undo();
    expect((await f.ops.database.get({ id: f.db })).database.config.pageLayouts).toEqual(
      updated.config.pageLayouts,
    );
  });

  it("lose a deleted option, but not the last one they are for", async () => {
    const f = await fixture();
    const layout = (n: number, match: string[]) => ({
      id: `00000000-0000-7000-8000-00000000000${n}`,
      name: `Layout ${n}`,
      match,
    });
    await f.ops.database.update({
      id: f.db,
      pageLayouts: {
        by: "Status",
        layouts: [layout(1, ["Done"]), layout(2, ["In progress", "Done"])],
      },
    });
    const layoutsOf = async () =>
      (await f.ops.database.get({ id: f.db })).database.config.pageLayouts!.layouts;
    const before = await layoutsOf();
    const option = f.status.config.options!.find((o) => o.name === "Done")!;
    await f.ops.database.deleteOption({ propertyId: f.status.id, optionId: option.id });
    // A layout for no option is the one for every other page.
    expect((await layoutsOf()).map((l) => l.match)).toEqual([["Done"], ["In progress"]]);
    await f.runtime.history.undo();
    expect(await layoutsOf()).toEqual(before);
  });

  it("are picked by a select or status property", async () => {
    const f = await fixture();
    await expect(
      f.ops.database.update({ id: f.db, pageLayouts: { by: "Estimate", layouts: [] } }),
    ).rejects.toThrow("select or status");
  });
});

describe("a relation's choices", () => {
  it("are limited by a filter over the other database, stored with ids", async () => {
    const f = await fixture();
    const updated = await f.ops.database.updateProperty({
      id: f.project.id,
      config: {
        relation: {
          ...f.project.config.relation!,
          filter: { type: "condition", propertyId: "Budget", op: "gte", value: 50 },
        },
      },
    });
    expect(updated.config.relation?.filter).toEqual({
      type: "condition",
      propertyId: f.budget.id,
      op: "gte",
      value: 50,
    });
    // The other side does not take it: it names this side's target.
    const reverse = (await f.ops.database.get({ id: f.projects.database.id })).properties.find(
      (p) => p.id === f.reverseId,
    )!;
    expect(reverse.config.relation?.filter).toBeUndefined();
    // The picker's query: the filter applied to the other database.
    const offered = await f.ops.database.query({
      databaseId: f.projects.database.id,
      view: { config: { filter: updated.config.relation!.filter! } },
    });
    expect(ids(offered)).toEqual(["Atlas"]);
    // Values outside the filter can still be set: it limits choices, not writes.
    await f.ops.database.setValues({
      databaseId: f.db,
      rowIds: [f.rows[3]!.id],
      set: { [f.project.id]: [f.boreal.id] },
    });
  });

  it("must name properties of the other database", async () => {
    const f = await fixture();
    const relation = f.project.config.relation!;
    await expect(
      f.ops.database.updateProperty({
        id: f.project.id,
        config: {
          relation: {
            ...relation,
            filter: { type: "condition", propertyId: "Estimate", op: "gt", value: 1 },
          },
        },
      }),
    ).rejects.toThrow('No property "Estimate"');
  });
});

describe("options and types", () => {
  it("keys a property named at the length limit within a key's", async () => {
    const { ops } = setup();
    const { database } = await ops.database.create({ workspaceId: WS, title: "Books" });
    const name = "x".repeat(200);
    const first = await ops.database.addProperty({ databaseId: database.id, name, type: "text" });
    const second = await ops.database.addProperty({ databaseId: database.id, name, type: "text" });
    expect([first.key, second.key]).toEqual(["x".repeat(120), `${"x".repeat(120)} 2`]);
    expect(second.name).toBe(name);
  });

  it("does not take a page's icon, cover or width for a property of that name", async () => {
    const { ops } = setup();
    const { database } = await ops.database.create({ workspaceId: WS, title: "Books" });
    const keys: string[] = [];
    for (const name of ["icon", "cover", "cover-position", "full-width", "Cover"])
      keys.push(
        (await ops.database.addProperty({ databaseId: database.id, name, type: "text" })).key,
      );
    expect(keys).toEqual(["icon 2", "cover 2", "cover-position 2", "full-width 2", "Cover"]);
  });

  it("renames an option in every row, adds unknown ones, converts on type change", async () => {
    const f = await fixture();
    const writing = (await f.ops.database.get({ id: f.db })).properties
      .find((p) => p.id === f.tags.id)!
      .config.options!.find((o) => o.name === "writing")!;
    const { rewritten } = await f.ops.database.updateOption({
      propertyId: f.tags.id,
      optionId: writing.id,
      name: "drafting",
    });
    expect(rewritten).toBe(2);
    const doc = await f.ops.doc.get({ id: f.rows[1]!.id, includeBody: false });
    expect(doc.document.properties.Tags).toEqual(["drafting", "review"]);

    const { converted } = await f.ops.database.changePropertyType({ id: f.tags.id, type: "text" });
    expect(converted).toBe(3);
    expect(
      (await f.ops.doc.get({ id: f.rows[1]!.id, includeBody: false })).document.properties.Tags,
    ).toBe("drafting, review");
    await f.runtime.history.undo();
    expect(
      (await f.ops.doc.get({ id: f.rows[1]!.id, includeBody: false })).document.properties.Tags,
    ).toEqual(["drafting", "review"]);
  });

  it("a renamed option keeps the filters and groups naming it, undone with the rename", async () => {
    const f = await fixture();
    const is = (value: string | string[], op: "eq" | "in" = "eq") =>
      ({ type: "condition", propertyId: f.status.id, op, value }) as const;
    const other = { type: "condition", propertyId: f.owner.id, op: "eq", value: "Done" } as const;
    const view = (await f.ops.database.get({ id: f.db })).views[0]!;
    await f.ops.database.update({ id: f.db, filter: is(["Done", "In progress"], "in") });
    await f.ops.database.updateView({
      id: view.id,
      config: {
        filter: { type: "group", combinator: "or", children: [is("Done"), other] },
        groupBy: { propertyId: f.status.id, direction: "asc", collapsed: ["Done", null] },
      },
    });
    const before = await f.ops.database.get({ id: f.db });
    const done = before.properties
      .find((p) => p.id === f.status.id)!
      .config.options!.find((o) => o.name === "Done")!;
    await f.ops.database.updateOption({
      propertyId: f.status.id,
      optionId: done.id,
      name: "Shipped",
    });
    const after = await f.ops.database.get({ id: f.db });
    expect(after.database.config.filter).toEqual(is(["Shipped", "In progress"], "in"));
    const config = after.views.find((v) => v.id === view.id)!.config;
    expect(config.filter).toEqual({
      type: "group",
      combinator: "or",
      children: [is("Shipped"), other],
    });
    expect(config.groupBy?.collapsed).toEqual(["Shipped", null]);
    await f.runtime.history.undo();
    const undone = await f.ops.database.get({ id: f.db });
    expect(undone.database.config).toEqual(before.database.config);
    expect(undone.views.map((v) => v.config)).toEqual(before.views.map((v) => v.config));
  });

  it("a deleted option leaves the filters and groups naming it, and comes back with undo", async () => {
    const f = await fixture();
    const status = (op: "eq" | "in", value: string | string[]) =>
      ({ type: "condition", propertyId: f.status.id, op, value }) as const;
    const owner = { type: "condition", propertyId: f.owner.id, op: "eq", value: "Done" } as const;
    const by = { propertyId: f.status.id, direction: "asc" } as const;
    const first = (await f.ops.database.get({ id: f.db })).views[0]!;
    await f.ops.database.update({
      id: f.db,
      filter: status("in", ["Done", "In progress", "Not started"]),
    });
    await f.ops.database.updateView({
      id: first.id,
      config: {
        filter: { type: "group", combinator: "or", children: [status("eq", "Done"), owner] },
        groupBy: { ...by, order: ["In progress", "Done", null], collapsed: ["Done", null] },
      },
    });
    const only = await f.ops.database.createView({
      databaseId: f.db,
      name: "Done only",
      type: "table",
      config: { filter: status("eq", "Done"), groupBy: { ...by, order: ["Done"] } },
    });
    const before = await f.ops.database.get({ id: f.db });
    const done = before.properties
      .find((p) => p.id === f.status.id)!
      .config.options!.find((o) => o.name === "Done")!;
    await f.ops.database.deleteOption({ propertyId: f.status.id, optionId: done.id });

    const after = await f.ops.database.get({ id: f.db });
    const configOf = (id: string) => after.views.find((v) => v.id === id)!.config;
    expect(after.database.config.filter).toEqual(status("in", ["In progress", "Not started"]));
    expect(configOf(first.id).filter).toEqual({
      type: "group",
      combinator: "or",
      children: [owner],
    });
    expect(configOf(first.id).groupBy).toEqual({
      ...by,
      order: ["In progress", null],
      collapsed: [null],
    });
    expect(configOf(only.id).filter).toBeNull();
    // An order without groups would hide them all.
    expect(configOf(only.id).groupBy).toEqual(by);

    await f.runtime.history.undo();
    const undone = await f.ops.database.get({ id: f.db });
    expect(undone.database.config).toEqual(before.database.config);
    expect(undone.views.map((v) => v.config)).toEqual(before.views.map((v) => v.config));
  });

  it("a changed type takes the filters it has no operator for along, undone with it", async () => {
    const f = await fixture();
    const estimate = (op: "between" | "eq", value: number | number[]) =>
      ({ type: "condition", propertyId: f.estimate.id, op, value }) as const;
    const owner = { type: "condition", propertyId: f.owner.id, op: "isEmpty" } as const;
    const { id } = (await f.ops.database.get({ id: f.db })).views[0]!;
    await f.ops.database.update({ id: f.db, filter: estimate("between", [1, 9]) });
    await f.ops.database.updateView({
      id,
      config: {
        filter: {
          type: "group",
          combinator: "or",
          children: [estimate("between", [1, 5]), estimate("eq", 3), owner],
        },
      },
    });
    const before = await f.ops.database.get({ id: f.db });
    await f.ops.database.changePropertyType({ id: f.estimate.id, type: "select" });
    const after = await f.ops.database.get({ id: f.db });
    expect(after.database.config.filter).toBeNull();
    expect(after.views.find((v) => v.id === id)!.config.filter).toEqual({
      type: "group",
      combinator: "or",
      children: [estimate("eq", 3), owner],
    });
    await f.runtime.history.undo();
    const undone = await f.ops.database.get({ id: f.db });
    expect(undone.database.config).toEqual(before.database.config);
    expect(undone.views.map((v) => v.config)).toEqual(before.views.map((v) => v.config));
    await f.runtime.history.redo();
    expect((await f.ops.database.get({ id: f.db })).views.map((v) => v.config)).toEqual(
      after.views.map((v) => v.config),
    );
  });

  it("a new status option joins the end of its group, so sorting follows the groups", async () => {
    const f = await fixture();
    const names = async () =>
      (await f.ops.database.get({ id: f.db })).properties
        .find((p) => p.id === f.status.id)!
        .config.options!.map((o) => o.name);
    await f.ops.database.setValues({
      databaseId: f.db,
      rowIds: [f.rows[0]!.id],
      set: { [f.status.id]: "Blocked" },
    });
    expect(await names()).toEqual(["Not started", "Blocked", "In progress", "Done"]);
    await f.ops.database.addOption({
      propertyId: f.status.id,
      option: { name: "In review", color: "purple", group: "inProgress" },
    });
    expect(await names()).toEqual(["Not started", "Blocked", "In progress", "In review", "Done"]);
  });

  it("checks values against the type", async () => {
    const f = await fixture();
    const error = await f.ops.database
      .setValues({ databaseId: f.db, rowIds: [f.rows[0]!.id], set: { [f.estimate.id]: "lots" } })
      .catch((e: unknown) => e);
    expect(String(error)).toMatch(/Estimate: Expected a number/);
  });
});

describe("rows", () => {
  it("creates rows with the values a view's filter and group imply", async () => {
    const f = await fixture();
    const view = await f.ops.database.createView({
      databaseId: f.db,
      name: "Mine",
      type: "board",
      config: {
        filter: {
          type: "group",
          combinator: "and",
          children: [
            { type: "condition", propertyId: f.owner.id, op: "contains", value: { me: true } },
            { type: "condition", propertyId: f.done.id, op: "eq", value: false },
          ],
        },
      },
    });
    expect(view.config.groupBy?.propertyId).toBe(f.status.id);
    const row = await f.ops.database.createRow({
      databaseId: f.db,
      viewId: view.id,
      group: "Done",
      title: "New",
    });
    expect(row.properties).toEqual({ Owner: ["me"], Done: false, Status: "Done" });
    const moved = await f.ops.database.moveRow({
      rowId: row.id,
      viewId: view.id,
      group: "In progress",
      beforeId: f.rows[0]!.id,
    });
    expect(moved.properties.Status).toBe("In progress");
    const children = (
      await f.ops.doc.listChildren({ workspaceId: WS, parentId: f.db })
    ).entries.map((e) => e.title);
    expect(children.indexOf("New")).toBe(children.indexOf("Write intro") - 1);
  });
});

describe("queries", () => {
  it("filters, sorts, groups and windows", async () => {
    const f = await fixture();
    const q = (config: Record<string, unknown>, window = {}) =>
      f.ops.database.query({
        databaseId: f.db,
        view: { type: "table", config },
        window,
        today: "2026-03-01",
      });

    expect(ids(await q({ sorts: [{ propertyId: f.estimate.id, direction: "desc" }] }))).toEqual([
      "Ship it",
      "Write intro",
      "review draft",
      "Plan",
    ]);
    // Empty values go last both ways.
    expect(ids(await q({ sorts: [{ propertyId: f.due.id, direction: "desc" }] }))).toEqual([
      "review draft",
      "Write intro",
      "Ship it",
      "Plan",
    ]);
    expect(ids(await q({ sorts: [{ propertyId: f.status.id }] }))).toEqual([
      "review draft",
      "Write intro",
      "Ship it",
      "Plan",
    ]);

    const mine = await q({
      filter: { type: "condition", propertyId: f.owner.id, op: "contains", value: { me: true } },
    });
    expect(ids(mine)).toEqual(["Write intro"]);
    const soon = await q({
      filter: {
        type: "condition",
        propertyId: f.due.id,
        op: "lte",
        value: { relative: "today", amount: 1, unit: "week" },
      },
    });
    expect(ids(soon)).toEqual(["Write intro"]);
    const notWriting = await q({
      filter: { type: "condition", propertyId: f.tags.id, op: "notContains", value: "writing" },
    });
    expect(ids(notWriting)).toEqual(["Ship it", "Plan"]);

    const grouped = await q(
      { groupBy: { propertyId: f.tags.id }, sorts: [{ propertyId: f.title.id }] },
      { offset: 0, limit: 2 },
    );
    expect(grouped.total).toBe(5);
    expect(grouped.groups.map((g) => [g.key, g.count, g.start])).toEqual([
      ["writing", 2, 0],
      ["review", 1, 2],
      ["planning", 1, 3],
      [null, 1, 4],
    ]);
    expect(grouped.rows.map((r) => [r.title, r.group])).toEqual([
      ["review draft", "writing"],
      ["Write intro", "writing"],
    ]);

    const column = await q({ groupBy: { propertyId: f.status.id } }, { group: "Done" });
    expect(ids(column)).toEqual(["Ship it"]);
    expect(column.groups.map((g) => g.key)).toEqual(["Not started", "In progress", "Done", null]);

    const calendar = await q(
      { layout: { calendarPropertyId: f.due.id } },
      { range: { start: "2026-03-11", end: "2026-03-20" } },
    );
    expect(ids(calendar)).toEqual(["review draft"]);
  });

  it("orders and matches text without regard to case and accents", async () => {
    const { ops } = setup();
    const created = await ops.database.create({ workspaceId: WS, title: "People" });
    const databaseId = created.database.id;
    const title = created.properties[0]!.id;
    const city = await ops.database.addProperty({ databaseId, name: "City", type: "text" });
    for (const [name, place] of [
      ["Zoe", "Århus"],
      ["Ørsted", "Oslo"],
      ["Émile", "arhus"],
      ["Emil", "Zürich"],
      ["Ängel", "ÅRHUS"],
      ["Emile", "Bergen"],
    ] as const) {
      await ops.database.createRow({ databaseId, title: name, values: { [city.id]: place } });
    }
    const q = (config: Record<string, unknown>) =>
      ops.database.query({ databaseId, view: { type: "table", config } });
    const sorted = async (direction: string) =>
      ids(await q({ sorts: [{ propertyId: title, direction }] }));
    expect(await sorted("asc")).toEqual(["Ängel", "Emil", "Emile", "Émile", "Ørsted", "Zoe"]);
    // What only an accent tells apart keeps its order in both directions.
    expect(await sorted("desc")).toEqual(["Zoe", "Ørsted", "Emile", "Émile", "Emil", "Ängel"]);

    const found = async (op: string, value: unknown) =>
      ids(
        await q({
          filter: { type: "condition", propertyId: city.id, op, value },
          sorts: [{ propertyId: title }],
        }),
      );
    const inArhus = ["Ängel", "Émile", "Zoe"];
    expect(await found("contains", "århu")).toEqual(inArhus);
    expect(await found("startsWith", "ÅR")).toEqual(inArhus);
    expect(await found("endsWith", "RHUS")).toEqual(inArhus);
    expect(await found("eq", "århus")).toEqual(inArhus);
    expect(await found("in", ["ARHUS", "zurich"])).toEqual(["Ängel", "Emil", "Émile", "Zoe"]);

    const groups = (await q({ groupBy: { propertyId: city.id } })).groups.map((g) => g.key);
    expect(groups).toEqual(["arhus", "ÅRHUS", "Århus", "Bergen", "Oslo", "Zürich"]);
  });

  it("sorts a relation by the titles of the pages it links to (lydiehq/lydie#383)", async () => {
    const f = await fixture();
    const project = (title: string) =>
      f.ops.database.createRow({ databaseId: f.projects.database.id, title });
    const aardvark = await project("aardvark");
    const zed = await project("Zed");
    const link = (row: number, ids: string[]) =>
      f.ops.database.setValues({
        databaseId: f.db,
        rowIds: [f.rows[row]!.id],
        set: { [f.project.id]: ids },
      });
    await link(0, [f.boreal.id]);
    await link(1, [f.atlas.id]);
    await link(2, [aardvark.id]);
    await link(3, [f.atlas.id, aardvark.id]);
    await f.ops.database.createRow({
      databaseId: f.db,
      title: "Loose",
      values: { [f.project.id]: [zed.id] },
    });
    await f.ops.doc.delete({ id: zed.id });
    const sorted = async (direction: "asc" | "desc") =>
      ids(
        await f.ops.database.query({
          databaseId: f.db,
          view: { type: "table", config: { sorts: [{ propertyId: f.project.id, direction }] } },
        }),
      );
    // A page in the trash is not shown in the cell, so "Loose" is empty: last both ways.
    expect(await sorted("asc")).toEqual([
      "Ship it",
      "review draft",
      "Plan",
      "Write intro",
      "Loose",
    ]);
    expect(await sorted("desc")).toEqual([
      "Write intro",
      "Plan",
      "review draft",
      "Ship it",
      "Loose",
    ]);
  });

  it("is not narrowed by a condition that has no value yet", async () => {
    const f = await fixture();
    const r = await f.ops.database.query({
      databaseId: f.db,
      view: {
        type: "table",
        config: {
          filter: {
            type: "group",
            combinator: "and",
            children: [
              { type: "condition", propertyId: f.due.id, op: "eq", value: "" },
              { type: "condition", propertyId: f.estimate.id, op: "gt", value: 2 },
            ],
          },
        },
      },
    });
    expect(ids(r)).toEqual(["Write intro", "Ship it"]);
  });

  it("matches a formula or rollup as the cell shows it", async () => {
    const f = await fixture();
    const { ops } = f;
    const add = (name: string, type: "formula" | "rollup" | "date" | "text", config = {}) =>
      ops.database.addProperty({ databaseId: f.db, name, type, config });
    const rollup = (name: string, targetPropertyId: string, fn: string) =>
      add(name, "rollup", {
        rollup: { relationPropertyId: f.project.id, targetPropertyId, function: fn },
      });
    await ops.doc.rename({ id: f.atlas.id, title: "Atlas project" });
    const start = await ops.database.addProperty({
      databaseId: f.projects.database.id,
      name: "Start",
      type: "date",
    });
    await ops.database.setValues({
      databaseId: f.projects.database.id,
      rowIds: [f.atlas.id],
      set: { [start.id]: "2026-03-01T09:30" },
    });
    const titles = await rollup("Projects", f.projects.properties[0]!.id, "showOriginal");
    const parts = await ops.database.addProperty({
      databaseId: f.db,
      name: "Pages",
      type: "formula",
      config: { expression: "note.Project" },
    });
    const latest = await rollup("Latest start", start.id, "latest");
    const share = await rollup("Share", f.budget.id, "percentNotEmpty");
    const big = await add("Big", "formula", { expression: "Estimate > 2" });
    const day = await add("Day", "formula", { expression: "Due.date()" });
    const name = await add("Loud", "formula", { expression: "file.name.upper()" });

    const matching = async (p: { id: string }, op: string, value: unknown) =>
      ids(
        await ops.database.query({
          databaseId: f.db,
          view: {
            type: "table",
            config: { filter: { type: "condition", propertyId: p.id, op, value } as FilterNode },
          },
        }),
      );
    const onAtlas = ["Write intro", "review draft"];
    expect(await matching(titles, "contains", "Atlas")).toEqual(onAtlas);
    expect(await matching(titles, "startsWith", "atlas")).toEqual(onAtlas);
    expect(await matching(titles, "endsWith", "Atlas")).toEqual([]);
    expect(await matching(titles, "notContains", "Atlas")).toEqual(["Ship it", "Plan"]);
    expect(await matching(parts, "contains", "project")).toEqual(onAtlas);
    expect(await matching(parts, "contains", f.boreal.id)).toEqual(["Ship it"]);
    expect(await matching(latest, "eq", "Mar 1, 2026")).toEqual(onAtlas);
    expect(await matching(latest, "lte", "2026-03-01")).toEqual(onAtlas);
    expect(await matching(latest, "gt", "2026-03-01T09:30")).toEqual([]);
    expect(await matching(share, "eq", "100%")).toEqual([...onAtlas, "Ship it"]);
    expect(await matching(big, "eq", "yes")).toEqual(["Write intro", "Ship it"]);
    expect(await matching(big, "eq", true)).toEqual(["Write intro", "Ship it"]);
    expect(await matching(day, "eq", "Mar 2, 2026")).toEqual(["Write intro"]);
    expect(await matching(day, "between", ["2026-03-10", "2026-03-01"])).toEqual(onAtlas);
    expect(await matching(name, "eq", "Plan")).toEqual(["Plan"]);
  });

  it("text is what it says in any case, an option only its own name", async () => {
    const f = await fixture();
    const matching = async (p: { id: string }, value: string, op = "eq") =>
      ids(
        await f.ops.database.query({
          databaseId: f.db,
          view: {
            type: "table",
            config: { filter: { type: "condition", propertyId: p.id, op, value } as FilterNode },
          },
        }),
      );
    expect(await matching(f.title, "plan")).toEqual(["Plan"]);
    expect(await matching(f.title, "plan", "neq")).toEqual([
      "Write intro",
      "review draft",
      "Ship it",
    ]);
    expect(await matching(f.status, "done")).toEqual([]);
    expect(await matching(f.owner, "ANA", "contains")).toEqual([]);
  });

  it("gives a page made in a view filtered by a relative date that day", async () => {
    const f = await fixture();
    const view = await f.ops.database.createView({
      databaseId: f.db,
      name: "Today",
      type: "table",
      config: {
        filter: {
          type: "condition",
          propertyId: f.due.id,
          op: "eq",
          value: { relative: "today" },
        },
      },
    });
    const input = { databaseId: f.db, viewId: view.id };
    await f.ops.database.createRow({ ...input, title: "New" });
    expect(ids(await f.ops.database.query(input))).toEqual(["New"]);
  });

  it("keeps each group's rows together when keys differ only in case", async () => {
    const f = await fixture();
    const note = await f.ops.database.addProperty({ databaseId: f.db, name: "Note", type: "text" });
    const values = ["foo", "Foo", "foo", "Foo"];
    for (const [i, row] of f.rows.entries()) {
      await f.ops.database.setValues({
        databaseId: f.db,
        rowIds: [row.id],
        set: { [note.id]: values[i]! },
      });
    }
    const r = await f.ops.database.query({
      databaseId: f.db,
      view: { type: "table", config: { groupBy: { propertyId: note.id } } },
    });
    expect(r.groups.map((g) => [g.key, g.count, g.start])).toEqual([
      ["Foo", 2, 0],
      ["foo", 2, 2],
    ]);
    expect(r.rows.map((x) => [x.title, x.group])).toEqual([
      ["review draft", "Foo"],
      ["Plan", "Foo"],
      ["Write intro", "foo"],
      ["Ship it", "foo"],
    ]);
  });

  it("sorts a formula's numbers before its text, and lists item by item", async () => {
    const f = await fixture();
    const mixed = await f.ops.database.addProperty({
      databaseId: f.db,
      name: "Mixed",
      type: "formula",
      config: { expression: 'if(Estimate > 2, Estimate, "5x")' },
    });
    const list = await f.ops.database.addProperty({
      databaseId: f.db,
      name: "List",
      type: "formula",
      config: { expression: "[Estimate, 1]" },
    });
    const sorted = async (propertyId: string) =>
      ids(
        await f.ops.database.query({
          databaseId: f.db,
          view: { type: "table", config: { sorts: [{ propertyId }] } },
        }),
      );
    // Estimates: Write intro 3, review draft 1, Ship it 8, Plan none.
    expect(await sorted(mixed.id)).toEqual(["Write intro", "Ship it", "review draft", "Plan"]);
    expect(await sorted(list.id)).toEqual(["review draft", "Write intro", "Ship it", "Plan"]);
  });

  it("sorts a multi-select by all its options, in their order", async () => {
    const { ops } = setup();
    const { database } = await ops.database.create({ workspaceId: WS, title: "Tagged" });
    const databaseId = database.id;
    const tags = await ops.database.addProperty({
      databaseId,
      name: "Tags",
      type: "multiSelect",
      config: { options: [{ name: "C" }, { name: "A" }, { name: "B" }] },
    });
    for (const list of ["AC", "A", "", "AB", "BA", "C"]) {
      await ops.database.createRow({
        databaseId,
        title: list || "none",
        values: { [tags.id]: [...list] },
      });
    }
    const sorted = async (direction: "asc" | "desc") =>
      ids(
        await ops.database.query({
          databaseId,
          view: { type: "table", config: { sorts: [{ propertyId: tags.id, direction }] } },
        }),
      );
    expect(await sorted("asc")).toEqual(["C", "A", "AC", "AB", "BA", "none"]);
    expect(await sorted("desc")).toEqual(["BA", "AB", "AC", "A", "C", "none"]);
  });

  it("reads a select's number as the option of that name", async () => {
    const f = await fixture();
    const level = await f.ops.database.addProperty({
      databaseId: f.db,
      name: "Level",
      type: "select",
      config: { options: [{ name: "1" }, { name: "2" }] },
    });
    for (const [i, value] of ["2", 1, "zzz"].entries()) {
      await f.ops.doc.setProperties({ id: f.rows[i]!.id, set: { Level: value } });
    }
    const q = (config: Record<string, unknown>) =>
      f.ops.database.query({ databaseId: f.db, view: { type: "table", config } });
    expect(ids(await q({ sorts: [{ propertyId: level.id }] }))).toEqual([
      "review draft",
      "Write intro",
      "Ship it",
      "Plan",
    ]);
    const grouped = await q({ groupBy: { propertyId: level.id } });
    expect(grouped.groups.map((g) => [g.key, g.count])).toEqual([
      ["1", 1],
      ["2", 1],
      ["zzz", 1],
      [null, 1],
    ]);
  });

  it.each(["day", "week", "month", "year"] as const)(
    "puts what is no day under no value, by %s",
    async (dateBucket) => {
      const f = await fixture();
      for (const [i, value] of ["now", "2026", "2026-02-30", "12:00"].entries()) {
        await f.ops.doc.setProperties({ id: f.rows[i]!.id, set: { Due: value } });
      }
      const r = await f.ops.database.query({
        databaseId: f.db,
        view: { type: "table", config: { groupBy: { propertyId: f.due.id, dateBucket } } },
      });
      expect(r.groups.map((g) => [g.key, g.count])).toEqual([[null, 4]]);
    },
  );

  it("group by a relation's live pages, by title", async () => {
    const f = await fixture();
    const { ops } = f;
    // Made first, so by id it comes before Boreal.
    await ops.doc.rename({ id: f.atlas.id, title: "zulu" });
    const gone = await ops.database.createRow({
      databaseId: f.projects.database.id,
      title: "Gone",
    });
    const unlinked = await ops.database.createRow({
      databaseId: f.projects.database.id,
      title: "Unlinked",
    });
    // "Ship it" links Boreal and Gone, "Plan" only Gone.
    const link = (rowId: string, pages: string[]) =>
      ops.database.setValues({ databaseId: f.db, rowIds: [rowId], set: { [f.project.id]: pages } });
    await link(f.rows[2]!.id, [f.boreal.id, gone.id]);
    await link(f.rows[3]!.id, [gone.id]);
    await ops.doc.delete({ id: gone.id });

    const groups = async (order?: (string | null)[]) =>
      (
        await ops.database.query({
          databaseId: f.db,
          view: {
            type: "table",
            config: { groupBy: { propertyId: f.project.id, ...(order ? { order } : {}) } },
          },
        })
      ).groups.map(({ key, label, count }) => [key, label, count]);
    expect(await groups()).toEqual([
      [f.boreal.id, "Boreal", 1],
      [f.atlas.id, "zulu", 2],
      [null, undefined, 1],
    ]);
    // An order of one's own keeps a page without rows, not one in the trash.
    expect(await groups([gone.id, unlinked.id, f.atlas.id])).toEqual([
      [unlinked.id, "Unlinked", 0],
      [f.atlas.id, "zulu", 2],
    ]);
    const empty = async (op: "isEmpty" | "isNotEmpty") =>
      ids(
        await ops.database.query({
          databaseId: f.db,
          view: {
            type: "table",
            config: { filter: { type: "condition", propertyId: f.project.id, op } },
          },
        }),
      );
    expect(await empty("isEmpty")).toEqual(["Plan"]);
    expect(await empty("isNotEmpty")).toEqual(["Write intro", "review draft", "Ship it"]);
  });

  it("order people by name, and those unknown by id", async () => {
    const f = await fixture();
    f.ports.state.people.set(WS, [
      { id: "me", name: "Zoe" },
      { id: "ana", name: "bo" },
    ]);
    const { ops } = f;
    await ops.database.setValues({
      databaseId: f.db,
      rowIds: [f.rows[1]!.id],
      set: { [f.owner.id]: ["ana", "me"] },
    });
    await ops.database.setValues({
      databaseId: f.db,
      rowIds: [f.rows[3]!.id],
      set: { [f.owner.id]: ["carl"] },
    });
    // Write intro: Zoe. review draft: bo, Zoe. Ship it: bo. Plan: carl.
    const r = await ops.database.query({
      databaseId: f.db,
      view: {
        type: "table",
        config: { sorts: [{ propertyId: f.owner.id }], groupBy: null },
      },
    });
    expect(ids(r)).toEqual(["Ship it", "review draft", "Plan", "Write intro"]);
    const grouped = await ops.database.query({
      databaseId: f.db,
      view: { type: "table", config: { groupBy: { propertyId: f.owner.id } } },
    });
    expect(grouped.groups.map(({ key, label, count }) => [key, label, count])).toEqual([
      ["ana", "bo", 2],
      ["carl", undefined, 1],
      ["me", "Zoe", 2],
    ]);

    const by = await ops.database.addProperty({ databaseId: f.db, name: "By", type: "createdBy" });
    await f.runtime
      .as({ type: "user", id: "ana" })
      .database.createRow({ databaseId: f.db, title: "By ana" });
    const authors = await ops.database.query({
      databaseId: f.db,
      view: {
        type: "table",
        config: { sorts: [{ propertyId: by.id }], groupBy: { propertyId: by.id } },
      },
    });
    expect(ids(authors)[0]).toBe("By ana");
    expect(authors.groups.map((g) => g.label)).toEqual(["bo", "Zoe"]);
  });

  it("group text in a number property after its numbers", async () => {
    const f = await fixture();
    const set = (i: number, value: string) =>
      f.ops.doc.setProperties({ id: f.rows[i]!.id, set: { [f.estimate.key]: value } });
    await set(0, "n/a");
    await set(1, "12");
    await set(3, "Later");
    const r = await f.ops.database.query({
      databaseId: f.db,
      view: { type: "table", config: { groupBy: { propertyId: f.estimate.id } } },
    });
    // Ship it is 8.
    expect(r.groups.map((g) => g.key)).toEqual(["8", "12", "Later", "n/a"]);
  });

  it("computes relations, rollups and formulas", async () => {
    const f = await fixture();
    const rollup = await f.ops.database.addProperty({
      databaseId: f.db,
      name: "Project budget",
      type: "rollup",
      config: {
        rollup: {
          relationPropertyId: f.project.id,
          targetPropertyId: f.budget.id,
          function: "sum",
        },
      },
    });
    const formula = await f.ops.database.addProperty({
      databaseId: f.db,
      name: "Cost",
      type: "formula",
      config: { expression: 'if(Estimate, Estimate * 10 + " €", "?")' },
    });
    const r = await f.ops.database.query({
      databaseId: f.db,
      view: {
        type: "table",
        config: {
          sorts: [{ propertyId: rollup.id, direction: "desc" }, { propertyId: f.estimate.id }],
        },
      },
    });
    expect(r.rows.map((x) => [x.title, x.computed[rollup.id], x.computed[formula.id]])).toEqual([
      ["review draft", 100, "10 €"],
      ["Write intro", 100, "30 €"],
      ["Ship it", 40, "80 €"],
      ["Plan", 0, "?"],
    ]);
    expect(r.rows[0]!.computed[f.project.id]).toEqual([{ id: f.atlas.id, title: "Atlas" }]);
  });
});

describe("inline databases", () => {
  it("resolve ![[Tasks.base#View]] embeds to the database document", async () => {
    const f = await fixture();
    const page = await f.ops.doc.create({
      workspaceId: WS,
      title: "Weekly",
      markdown: "Plan\n\n![[Tasks.base#Board]]\n",
    });
    const { backlinks } = await f.ops.doc.backlinks({ id: f.db });
    expect(backlinks).toEqual([
      expect.objectContaining({
        source: expect.objectContaining({ id: page.id }),
        kind: "embed",
        targetRef: "Tasks.base",
        targetHeading: "Board",
      }),
    ]);
    // An embed written before the database existed resolves once it does.
    const early = await f.ops.doc.create({
      workspaceId: WS,
      title: "Early",
      markdown: "![[Reading.base]]",
    });
    const reading = await f.ops.database.create({ workspaceId: WS, title: "Reading" });
    expect(
      (await f.ops.doc.backlinks({ id: reading.database.id })).backlinks.map((b) => b.source.id),
    ).toEqual([early.id]);
  });
});

describe(".base round trip through operations", () => {
  it("applies what fromBase reads", async () => {
    const f = await fixture();
    const def = await f.ops.database.get({ id: f.db });
    const text = toBase(
      {
        id: def.database.id,
        config: def.database.config,
        properties: def.properties,
        views: def.views,
      },
      { folder: "Tasks" },
    );
    let n = 0;
    const read = fromBase(text, { newId: () => `01JD${String(n++).padStart(22, "0")}` });
    expect(read.id).toBe(f.db);
    const applied = await f.ops.database.setDefinition({ id: f.db, definition: read.definition });
    expect(
      applied.properties.map(({ id, name, type, key, config }) => ({
        id,
        name,
        type,
        key,
        config,
      })),
    ).toEqual(
      def.properties.map(({ id, name, type, key, config }) => ({ id, name, type, key, config })),
    );
    expect(applied.views.map((v) => v.config)).toEqual(def.views.map((v) => v.config));
  });
});

describe("evaluate", () => {
  const scope: Scope = {
    note: (name) => ({ price: 12.5, tags: ["a", "b"], title: "Hi" })[name] ?? null,
    file: (name) => (name === "name" ? "Note" : null),
    formula: () => null,
    now: Date.parse("2026-03-01T10:00:00Z"),
    today: "2026-03-01",
  };
  it.each([
    ["price * 2", 25],
    ['price.toFixed(1) + " $"', "12.5 $"],
    ['tags.contains("b") && !tags.contains("c")', true],
    ['tags.map(value.upper()).join("-")', "A-B"],
    ['tags.reduce(acc + value, "")', "ab"],
    ['(date("2026-03-10") - today()) / 86400000', 9],
    ['(today() + "1M").format("YYYY-MM-DD")', "2026-04-01"],
    ['(date("2026-01-31") + "1M").format("YYYY-MM-DD")', "2026-02-28"],
    ['(date("2026-03-31") - "1 month").format("YYYY-MM-DD")', "2026-02-28"],
    ['(date("2024-02-29") + "1y").format("YYYY-MM-DD")', "2025-02-28"],
    ["if(missing, 1, 2)", 2],
    ["file.name.lower()", "note"],
    ["[1, 2, 3].filter(value > 1).length", 2],
  ])("%s", (source, expected) => {
    expect(evaluate(parseExpression(source), scope)).toEqual(expected);
  });
});

describe("agent-level operations", () => {
  it("write rows by property name, change schema and views in one step each", async () => {
    const f = await fixture();
    const written = await f.ops.database.writeRows({
      databaseId: f.db,
      rows: [{ values: { Name: "From an agent", estimate: 2, Tags: ["new"] } }],
    });
    expect(written.rows).toMatchObject([{ title: "From an agent", action: "created" }]);
    const row = await f.ops.doc.get({ id: written.rows[0]!.id, includeBody: false });
    expect(row.document.title).toBe("From an agent");
    expect(row.document.properties).toMatchObject({ Estimate: 2, Tags: ["new"] });

    const schema = await f.ops.database.changeSchema({
      databaseId: f.db,
      add: [{ name: "Notes", type: "text" }],
      update: [{ property: "Estimate", name: "Points" }],
    });
    expect(schema.properties.map((p) => p.name)).toContain("Points");
    expect(schema.properties.map((p) => p.name)).toContain("Notes");

    const views = await f.ops.database.changeViews({
      databaseId: f.db,
      add: [{ name: "Calendar", type: "calendar" }],
    });
    expect(views.views.map((v) => v.name)).toContain("Calendar");

    // One undo step each.
    await f.runtime.history.undo();
    expect((await f.ops.database.get({ id: f.db })).views.map((v) => v.name)).not.toContain(
      "Calendar",
    );
  });

  it("names properties and views by name in view configs and queries", async () => {
    const f = await fixture();
    const changed = await f.ops.database.changeViews({
      databaseId: f.db,
      add: [
        {
          name: "Open work",
          type: "board",
          config: {
            filter: { type: "condition", propertyId: "status", op: "neq", value: "Done" },
            sorts: [{ propertyId: "Estimate", direction: "desc" }],
            groupBy: { propertyId: "Status" },
            columns: [{ propertyId: "tags", visible: false }],
            summaries: { Estimate: "Sum" },
          },
        },
      ],
    });
    const view = (await f.ops.database.get({ id: f.db })).views.find(
      (v) => v.name === "Open work",
    )!;
    expect(changed.views.map((v) => v.id)).toContain(view.id);
    // Stored with ids.
    expect(view.config.filter).toMatchObject({ propertyId: f.status.id });
    expect(view.config.sorts).toEqual([{ propertyId: f.estimate.id, direction: "desc" }]);
    expect(view.config.groupBy).toMatchObject({ propertyId: f.status.id });
    expect(view.config.columns).toContainEqual(
      expect.objectContaining({ propertyId: f.tags.id, visible: false }),
    );
    expect(view.config.summaries).toEqual({ [f.estimate.id]: "Sum" });

    const byName = await f.ops.database.query({ databaseId: f.db, viewId: "open WORK" });
    expect(ids(byName).sort()).toEqual(["Plan", "Write intro", "review draft"]);
    const adHoc = await f.ops.database.query({
      databaseId: f.db,
      view: { type: "table", config: { sorts: [{ propertyId: "Name" }] } },
      window: { offset: 0, limit: 2 },
    });
    expect(ids(adHoc)).toEqual(["Plan", "review draft"]);
    expect(adHoc.hasMore).toBe(true);
    const rest = await f.ops.database.query({
      databaseId: f.db,
      view: { type: "table", config: { sorts: [{ propertyId: "Name" }] } },
      window: { offset: 2, limit: 2 },
    });
    expect(rest.hasMore).toBe(false);

    await f.ops.database.changeViews({
      databaseId: f.db,
      update: [{ view: "Open work", config: { sorts: [{ propertyId: "due" }] } }],
    });
    expect(
      (await f.ops.database.get({ id: f.db })).views.find((v) => v.id === view.id)!.config.sorts,
    ).toEqual([{ propertyId: f.due.id, direction: "asc" }]);

    await f.ops.database.addProperty({ databaseId: f.db, name: "status", type: "text", key: "s2" });
    await expect(
      f.ops.database.query({
        databaseId: f.db,
        view: { type: "table", config: { sorts: [{ propertyId: "STATUS" }] } },
      }),
    ).rejects.toMatchObject({ code: "invalid_input", message: expect.stringContaining("Several") });
    await expect(f.ops.database.query({ databaseId: f.db, viewId: "Nope" })).rejects.toMatchObject({
      code: "invalid_input",
      hint: expect.stringContaining("Open work"),
    });
  });

  it("writes rows by unique id with their body, in one undo step", async () => {
    const f = await fixture();
    await f.ops.database.addProperty({
      databaseId: f.db,
      name: "ID",
      type: "uniqueId",
      key: "ID",
      config: { prefix: "TSK" },
    });
    const written = await f.ops.database.writeRows({
      databaseId: f.db,
      rows: [
        { title: "With a body", values: { Status: "Done" }, markdown: "## Notes\n\nFirst.\n" },
        { id: "TSK-1", markdown: "Rewritten." },
        { id: "tsk-2", values: { Estimate: 5 } },
      ],
    });
    expect(written.rows.map((r) => [r.title, r.uniqueId, r.action])).toEqual([
      ["With a body", "TSK-5", "created"],
      ["Write intro", "TSK-1", "updated"],
      ["review draft", "TSK-2", "updated"],
    ]);
    const created = await f.ops.doc.get({ id: written.rows[0]!.id });
    expect(created.body?.markdown).toBe("## Notes\n\nFirst.\n");
    expect((await f.ops.doc.get({ id: f.rows[0]!.id })).body?.markdown).toBe("Rewritten.");

    await expect(
      f.ops.database.writeRows({ databaseId: f.db, rows: [{ id: "TSK-99", title: "x" }] }),
    ).rejects.toMatchObject({ code: "not_found" });

    await f.runtime.history.undo();
    expect(
      (await f.ops.doc.get({ id: written.rows[0]!.id, includeBody: false })).document.deletedAt,
    ).not.toBeNull();
    expect((await f.ops.doc.get({ id: f.rows[0]!.id })).body?.markdown).toBe("");
    expect(
      (await f.ops.doc.get({ id: f.rows[1]!.id, includeBody: false })).document.properties.Estimate,
    ).toBe(1);
  });

  it("rejects unknown references before writing anything", async () => {
    const f = await fixture();
    const before = (await f.ops.doc.listChildren({ workspaceId: WS, parentId: f.db })).entries
      .length;
    let error: unknown;
    try {
      await f.ops.database.writeRows({
        databaseId: f.db,
        rows: [{ title: "ok" }, { title: "bad", values: { Nope: 1 } }],
      });
    } catch (e) {
      error = e;
    }
    expect(String((error as Error).message)).toContain('No property "Nope"');
    expect((error as { hint?: string }).hint).toContain("Estimate");
    expect(
      (await f.ops.doc.listChildren({ workspaceId: WS, parentId: f.db })).entries,
    ).toHaveLength(before);
  });
});

describe("links in properties", () => {
  it("indexes [[links]] in properties and relation values, next to body links", async () => {
    const f = await fixture();
    const target = await f.ops.doc.create({ workspaceId: WS, title: "Target" });
    const note = await f.ops.doc.create({
      workspaceId: WS,
      title: "Note",
      properties: { related: "[[Target]]", tags: ["x"] },
    });
    const sources = async (id: string) =>
      (await f.ops.doc.backlinks({ id })).backlinks.map((b) => [
        b.source.title,
        b.sourceProperty ?? null,
      ]);
    expect(await sources(target.id)).toEqual([["Note", "related"]]);

    // A body save keeps property links; a property change keeps body links.
    await f.ops.doc.updateBody({ id: note.id, markdown: "See [[Target]]" });
    expect(
      (await sources(target.id)).sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
    ).toEqual([
      ["Note", null],
      ["Note", "related"],
    ]);
    await f.ops.doc.setProperties({ id: note.id, unset: ["related"] });
    expect(await sources(target.id)).toEqual([["Note", null]]);

    // Relation values are links from the row to the related document.
    await f.ops.database.setValues({
      databaseId: f.db,
      rowIds: [f.rows[0]!.id],
      set: { [f.project.id]: [f.boreal.id] },
    });
    const fromRows = (await f.ops.doc.backlinks({ id: f.boreal.id })).backlinks.filter(
      (b) => b.source.id === f.rows[0]!.id,
    );
    expect(fromRows.map((b) => b.sourceProperty)).toEqual([f.project.key]);
    // Undo removes it again.
    await f.runtime.history.undo();
    expect(
      (await f.ops.doc.backlinks({ id: f.boreal.id })).backlinks.some(
        (b) => b.source.id === f.rows[0]!.id,
      ),
    ).toBe(false);
  });
});

describe("view config patches (LYD-249)", () => {
  it("updateView and query overrides keep the fields not given", async () => {
    const f = await fixture();
    const view = (await f.ops.database.get({ id: f.db })).views[0]!;
    const filter = {
      type: "condition" as const,
      propertyId: f.done.id,
      op: "eq" as const,
      value: false,
    };
    await f.ops.database.updateView({
      id: view.id,
      config: { filter, groupBy: { propertyId: f.status.id }, limit: 10 },
    });
    const updated = await f.ops.database.updateView({
      id: view.id,
      config: { sorts: [{ propertyId: f.estimate.id, direction: "desc" }] },
    });
    expect(updated.config).toMatchObject({
      filter,
      groupBy: { propertyId: f.status.id },
      limit: 10,
      sorts: [{ propertyId: f.estimate.id, direction: "desc" }],
    });

    // A query that overrides only the sorts still uses the saved filter.
    const r = await f.ops.database.query({
      databaseId: f.db,
      viewId: view.id,
      view: { type: "table", config: { sorts: [{ propertyId: f.estimate.id, direction: "asc" }] } },
    });
    expect(ids(r)).not.toContain("Ship it");

    // One undo step restores the previous config exactly.
    await f.runtime.history.undo();
    const back = (await f.ops.database.get({ id: f.db })).views[0]!;
    expect(back.config.sorts).toEqual([]);
    expect(back.config.filter).toEqual(filter);
  });
});

it("database.create ignores teamspaceId locally (LYD-245)", async () => {
  const { ops } = setup();
  const created = await ops.database.create({ workspaceId: WS, title: "T", teamspaceId: "ts_1" });
  const doc = await ops.doc.get({ id: created.database.id, includeBody: false });
  expect(doc.document).not.toHaveProperty("teamspaceId");
  expect(doc.document.parentId).toBeNull();
});

describe("row templates (LYD-209)", () => {
  it("are not rows of any view but stay documents and templates", async () => {
    const f = await fixture();
    const template = f.rows[3]!;
    await f.ops.database.update({ id: f.db, templateIds: [template.id] });
    const r = await f.ops.database.query({ databaseId: f.db });
    expect(ids(r)).not.toContain(template.title);
    expect(r.total).toBe(f.rows.length - 1);
    expect((await f.ops.database.listTemplates({ databaseId: f.db })).templates).toHaveLength(1);
    // Deleted templates drop out of the list; the id stays in the config for restore.
    await f.ops.doc.delete({ id: template.id });
    expect((await f.ops.database.listTemplates({ databaseId: f.db })).templates).toEqual([]);
    await f.runtime.history.undo();
    expect((await f.ops.database.listTemplates({ databaseId: f.db })).templates).toHaveLength(1);
  });

  it("have a default, set and cleared through update, undone in one step", async () => {
    const f = await fixture();
    const [a, b] = [f.rows[2]!, f.rows[3]!];
    const config = async () => (await f.ops.database.get({ id: f.db })).database.config;
    await f.ops.database.update({ id: f.db, templateIds: [a.id, b.id] });
    await expect(
      f.ops.database.update({ id: f.db, defaultTemplateId: f.rows[0]!.id }),
    ).rejects.toThrow("one of the templates");
    await f.ops.database.update({ id: f.db, defaultTemplateId: b.id });
    expect((await config()).defaultTemplateId).toBe(b.id);
    await f.runtime.history.undo();
    expect(await config()).not.toHaveProperty("defaultTemplateId");
    await f.runtime.history.redo();
    expect((await config()).defaultTemplateId).toBe(b.id);
    // A page that stops being a template stops being the default; undo brings both back.
    await f.ops.database.update({ id: f.db, templateIds: [a.id] });
    expect(await config()).not.toHaveProperty("defaultTemplateId");
    await f.runtime.history.undo();
    expect(await config()).toMatchObject({ templateIds: [a.id, b.id], defaultTemplateId: b.id });
    // Other settings leave it alone; null clears it.
    await f.ops.database.update({ id: f.db, filter: null });
    expect((await config()).defaultTemplateId).toBe(b.id);
    await f.ops.database.update({ id: f.db, defaultTemplateId: null });
    expect(await config()).not.toHaveProperty("defaultTemplateId");
  });
});
