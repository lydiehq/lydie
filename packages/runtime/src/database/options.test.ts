// Every way to write an option's name, or a list of options, finds the option that is meant.
import { describe, expect, it } from "bun:test";

import { optionKey } from "@lydie/contract";
import type { DatabaseDefinition, DatabaseProperty, FilterNode } from "@lydie/contract";

import { createMemoryPorts } from "../memory/index.ts";
import { createRuntime } from "../runtime.ts";

const WS = "ws1";
const at = (minute: number) => new Date(Date.UTC(2026, 2, 1, 10, minute)).toISOString();

async function setup(type: "select" | "status" | "multiSelect" = "select") {
  const ports = createMemoryPorts();
  let minute = 0;
  const clock = { now: () => new Date(at(minute)) };
  const runtime = createRuntime({ ...ports, actor: { type: "user", id: "ann" }, clock });
  // The hosted core applying what a device wrote earlier.
  const server = createRuntime({ ...ports, actor: { type: "user", id: "bob" }, clock });
  const { ops } = runtime;
  const db = (await ops.database.create({ workspaceId: WS, title: "Tasks" })).database.id;
  const status = await ops.database.addProperty({
    databaseId: db,
    name: "Status",
    type,
    config: { options: [{ name: "Todo", color: "red" }, { name: "Done" }] },
  });
  const filter: FilterNode = {
    type: "condition",
    propertyId: status.id,
    op: type === "multiSelect" ? "contains" : "eq",
    value: "Todo",
  };
  const view = await ops.database.createView({
    databaseId: db,
    name: "Open",
    type: "table",
    config: { filter } as never,
  });
  const todo = type === "multiSelect" ? ["Todo"] : "Todo";
  const row = await ops.database.createRow({
    databaseId: db,
    title: "A",
    values: { [status.id]: todo },
  });
  const [first, second] = status.config.options!;
  const get = () => ops.database.get({ id: db }) as Promise<DatabaseDefinition>;
  const property = async () => (await get()).properties.find((p) => p.id === status.id)!;
  return {
    ports,
    runtime,
    ops,
    db,
    status,
    todo: first!,
    done: second!,
    row: row.id,
    get,
    property,
    options: async () => (await property()).config.options!.map((o) => o.name),
    value: (id = row.id) => ports.state.docs.get(id)!.properties.Status,
    filterValue: async () =>
      ((await get()).views.find((v) => v.id === view.id)!.config.filter as { value?: unknown })
        .value,
    clock: (to: number) => void (minute = to),
    upload: (operation: string, input: unknown, madeAt: string) =>
      server.execute(operation as never, input as never, { replay: true, madeAt }),
  };
}

const renamed = (p: DatabaseProperty, from: string, to: string) =>
  p.config.options!.map((o) => (o.name === from ? { ...o, name: to } : o));

describe("a list of options", () => {
  for (const type of ["select", "status", "multiSelect"] as const)
    it(`renames the option with the same id in rows and filters (${type})`, async () => {
      const s = await setup(type);
      await s.ops.database.changeSchema({
        databaseId: s.db,
        update: [{ property: "Status", config: { options: renamed(s.status, "Todo", "Open") } }],
      });
      expect(await s.options()).toEqual(["Open", "Done"]);
      expect(s.value()).toEqual(type === "multiSelect" ? ["Open"] : "Open");
      expect(await s.filterValue()).toBe("Open");
      await s.runtime.history.undo();
      expect(await s.property()).toMatchObject({ config: s.status.config });
      expect(s.value()).toEqual(type === "multiSelect" ? ["Todo"] : "Todo");
      expect(await s.filterValue()).toBe("Todo");
    });

  it("says what it renamed", async () => {
    const s = await setup();
    const out = await s.ops.database.changeSchema({
      databaseId: s.db,
      update: [{ property: "Status", config: { options: renamed(s.status, "Todo", "Open") } }],
    });
    expect(out.renamedOptions).toEqual([{ property: "Status", from: "Todo", to: "Open" }]);
  });

  it("swaps two names", async () => {
    const s = await setup();
    const b = await s.ops.database.createRow({
      databaseId: s.db,
      values: { [s.status.id]: "Done" },
    });
    await s.ops.database.updateProperty({
      id: s.status.id,
      config: {
        options: [
          { ...s.todo, name: "Done" },
          { ...s.done, name: "Todo" },
        ],
      },
    });
    expect([s.value(), s.value(b.id), await s.filterValue()]).toEqual(["Done", "Todo", "Done"]);
  });

  it("knows an option without an id by its name", async () => {
    const s = await setup();
    await s.ops.database.changeSchema({
      databaseId: s.db,
      update: [
        {
          property: "Status",
          config: {
            options: [{ name: "todo", color: "red" }, { name: "Done" }, { name: "Later" }],
          },
        },
      ],
    });
    const options = (await s.property()).config.options!;
    expect(options.slice(0, 2)).toEqual([s.todo, s.done]);
    expect(options.map((o) => o.name)).toEqual(["Todo", "Done", "Later"]);
  });

  it("renames with a changed type", async () => {
    const s = await setup();
    await s.ops.database.changePropertyType({
      id: s.status.id,
      type: "multiSelect",
      config: { options: renamed(s.status, "Todo", "Open") },
    });
    expect([s.value(), await s.filterValue()]).toEqual([["Open"], "Open"]);
  });

  it("renames in a whole definition, and leaves what already says the new name", async () => {
    const s = await setup();
    const b = await s.ops.database.createRow({
      databaseId: s.db,
      values: { [s.status.id]: "Done" },
    });
    const { database, properties, views } = await s.get();
    const config = {
      options: [
        { ...s.todo, name: "Done" },
        { ...s.done, name: "Closed" },
      ],
    };
    await s.ops.database.setDefinition({
      id: s.db,
      definition: {
        config: database.config,
        properties: properties.map((p) => (p.id === s.status.id ? { ...p, config } : p)),
        views,
      },
    });
    // Another copy of the folder may have renamed the rows before its definition arrives.
    expect([s.value(), s.value(b.id), await s.filterValue()]).toEqual(["Done", "Done", "Done"]);
    await s.runtime.history.undo();
    expect([s.value(), await s.filterValue(), await s.options()]).toEqual([
      "Todo",
      "Todo",
      ["Todo", "Done"],
    ]);
  });
});

describe("an option's name", () => {
  it("is found whatever its case, outer spaces and composition", async () => {
    const s = await setup();
    await s.ops.database.addOption({ propertyId: s.status.id, option: { name: "Caf\u00e9" } });
    for (const [written, meant] of [
      ["done", "Done"],
      [" DONE ", "Done"],
      ["cafe\u0301", "Caf\u00e9"],
    ]) {
      const out = await s.ops.database.writeRows({
        databaseId: s.db,
        rows: [{ id: s.row, values: { Status: written! } }],
      });
      expect(s.value()).toBe(meant!);
      expect(out.addedOptions).toBeUndefined();
    }
    expect(await s.options()).toEqual(["Todo", "Done", "Caf\u00e9"]);
  });

  it("is the one spelled exactly so where two differ only in case", async () => {
    const s = await setup();
    await s.ops.database.addOption({ propertyId: s.status.id, option: { name: "done" } });
    await s.ops.database.setValues({
      databaseId: s.db,
      rowIds: [s.row],
      set: { [s.status.id]: "done" },
    });
    expect(s.value()).toBe("done");
  });

  it("is added once when nothing has it, and the answer says so", async () => {
    const s = await setup();
    const out = await s.ops.database.writeRows({
      databaseId: s.db,
      rows: [{ values: { Status: "Later" } }, { values: { Status: "later" } }],
    });
    expect(out.addedOptions).toEqual([
      { propertyId: s.status.id, property: "Status", option: "Later" },
    ]);
    expect(out.rows.map((r) => s.value(r.id))).toEqual(["Later", "Later"]);
    const page = await s.ops.doc.update({ id: s.row, properties: { Status: "Never" } });
    expect(page.addedOptions).toMatchObject([{ option: "Never" }]);
    expect(await s.options()).toEqual(["Todo", "Done", "Later", "Never"]);
  });

  it("is found in saved filters and in properties written to the page", async () => {
    const s = await setup();
    await s.ops.doc.setProperties({ id: s.row, set: { Status: "DONE" } });
    expect(s.value()).toBe("Done");
    await s.ops.database.changeViews({
      databaseId: s.db,
      update: [
        {
          view: "Open",
          config: { filter: { type: "condition", propertyId: "Status", op: "eq", value: "done" } },
        },
      ],
    });
    expect(await s.filterValue()).toBe("Done");
    await s.ops.doc.setProperties({ id: s.row, set: { Status: "Blocked" } });
    expect([s.value(), await s.options()]).toEqual(["Blocked", ["Todo", "Done"]]);
  });

  it("is one option where a text property becomes a select", async () => {
    const s = await setup();
    const p = await s.ops.database.addProperty({ databaseId: s.db, name: "Size", type: "text" });
    for (const value of ["Big", "big", "Small"])
      await s.ops.database.createRow({ databaseId: s.db, values: { [p.id]: value } });
    const { property } = await s.ops.database.changePropertyType({ id: p.id, type: "select" });
    expect(property.config.options!.map((o) => o.name)).toEqual(["Big", "Small"]);
  });
});

describe("a former name", () => {
  async function afterRename() {
    const s = await setup();
    s.clock(10);
    await s.ops.database.updateOption({
      propertyId: s.status.id,
      optionId: s.todo.id,
      name: "Open",
    });
    const write = (name: string, madeAt: string, more = {}) =>
      s.upload(
        "database.setValues",
        { databaseId: s.db, rowIds: [s.row], set: { [s.status.id]: name }, ...more },
        madeAt,
      );
    s.clock(30);
    return { ...s, write };
  }

  it("still means the option when a device that was offline sends it", async () => {
    const s = await afterRename();
    await s.write("Done", at(20));
    await s.write("Todo", at(5));
    expect([s.value(), await s.options()]).toEqual(["Open", ["Open", "Done"]]);
  });

  it("means what it meant then, once another option has it", async () => {
    const s = await afterRename();
    s.clock(15);
    await s.ops.database.addOption({ propertyId: s.status.id, option: { name: "Todo" } });
    s.clock(30);
    await s.write("Todo", at(5));
    expect(s.value()).toBe("Open");
    await s.write("Todo", at(20));
    expect(s.value()).toBe("Todo");
  });

  it("is a new option where someone made one of that name", async () => {
    const s = await afterRename();
    const id = "019b0000-0000-7000-8000-000000000001";
    await s.write("Todo", at(20), {
      newOptions: { [s.status.id]: [{ id, name: "Todo", color: "blue" }] },
    });
    expect([s.value(), await s.options()]).toEqual(["Todo", ["Open", "Done", "Todo"]]);
  });

  it("in a list made before the rename does not take the new name back", async () => {
    const s = await afterRename();
    await s.upload(
      "database.updateProperty",
      { id: s.status.id, config: { options: [s.todo, s.done] } },
      at(5),
    );
    expect([s.value(), await s.options()]).toEqual(["Open", ["Open", "Done"]]);
  });

  it("outlives lists from apps that do not know of it", async () => {
    const s = await afterRename();
    const { formerNames } = (await s.property()).config.options![0]!;
    expect(formerNames).toEqual([{ name: "Todo", until: at(10) }]);
    const { database, properties, views } = await s.get();
    const config = { options: [{ ...s.todo, name: "Open" }, s.done] };
    await s.ops.database.updateProperty({ id: s.status.id, config });
    await s.ops.database.updateProperty({ id: s.status.id, config, exact: true });
    await s.ops.database.setDefinition({
      id: s.db,
      definition: {
        config: database.config,
        properties: properties.map((p) => (p.id === s.status.id ? { ...p, config } : p)),
        views,
      },
    });
    expect((await s.property()).config.options![0]!.formerNames).toEqual(formerNames);
  });
});

it("an undone rename leaves the option someone added since", async () => {
  const s = await setup();
  const bob = createRuntime({ ...s.ports, actor: { type: "user", id: "bob" } });
  await s.ops.database.changeSchema({
    databaseId: s.db,
    update: [{ property: "Status", config: { options: renamed(s.status, "Todo", "Open") } }],
  });
  await bob.ops.database.addOption({ propertyId: s.status.id, option: { name: "Blocked" } });
  await expect(s.runtime.history.undo()).rejects.toMatchObject({ code: "conflict" });
  expect([s.value(), await s.options()]).toEqual(["Open", ["Open", "Done", "Blocked"]]);
});

// People, agents and devices that were offline, at random. What a name means is followed by the option's id.
describe("random changes", () => {
  const NAMES = [
    "Todo",
    "todo",
    "Doing",
    "DONE",
    "Done",
    "Later",
    " later ",
    "Caf\u00e9",
    "cafe\u0301",
  ];
  const RUNS = Number(process.env.OPTION_RUNS ?? 150);

  async function play(seed: number, undoes: boolean) {
    let state = seed * 2654435761;
    const next = (n: number) => {
      state = (Math.imul(state ^ (state >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
      return (state >>> 8) % n;
    };
    const pick = <T>(list: readonly T[]) => list[next(list.length)]!;
    const s = await setup(pick(["select", "status"] as const));
    const agent = { type: "agent", id: "a", app: "claude", onBehalfOf: "ann" } as const;
    const ops = s.runtime.as(agent, "*", { scope: "agent" });
    const person = s.runtime.as({ type: "user", id: "ann" }, "*", { scope: "person" });
    const rows = [s.row];
    for (let i = 0; i < 2; i++)
      rows.push((await s.ops.database.createRow({ databaseId: s.db, title: `${i}` })).id);
    const list = async () => (await s.property()).config.options!;
    // Made by someone on purpose, whatever there was already.
    const meant = new Set<string>();
    // Left out of a list: rows that had one keep its name.
    const dropped = new Set<string>();
    const written: { name: string; id: string; row: string; madeAt: string }[] = [];
    const allowed = async (change: Promise<unknown>) => {
      try {
        await change;
        return true;
      } catch (error) {
        if (["conflict", "invalid_input"].includes((error as { code: string }).code)) return false;
        throw error;
      }
    };

    for (let step = 1; step <= 30; step++) {
      s.clock(step * 2);
      const options = await list();
      const option = pick(options);
      const name = pick(NAMES);
      const row = pick(rows);
      switch (next(undoes ? 9 : 8)) {
        case 0: {
          const input = { propertyId: s.status.id, optionId: option.id, name };
          if (await allowed(person.database.updateOption(input))) meant.add(optionKey(name));
          break;
        }
        case 1: {
          const config = { options: renamed(await s.property(), option.name, name.trim()) };
          const change = { databaseId: s.db, update: [{ property: "Status", config }] };
          if (await allowed(ops.database.changeSchema(change))) meant.add(optionKey(name));
          break;
        }
        case 2: {
          const names = [...options.map((o) => pick([o.name, o.name.toUpperCase()])), name];
          const left = names.filter(() => next(5) > 0);
          const config = { options: left.map((each) => ({ name: each })) };
          const change = { databaseId: s.db, update: [{ property: "Status", config }] };
          if (left.length > 0 && (await allowed(ops.database.changeSchema(change)))) {
            const ids = new Set((await list()).map((o) => o.id));
            for (const o of options) if (!ids.has(o.id)) dropped.add(o.name);
          }
          break;
        }
        case 3:
          await ops.database.writeRows({
            databaseId: s.db,
            rows: [{ id: row, values: { Status: name } }],
          });
          break;
        case 4:
          written.push({ name: option.name, id: option.id, row, madeAt: at(step * 2 + 1) });
          break;
        case 5: {
          const late = written.splice(next(written.length || 1), 1)[0];
          if (!late) break;
          const input = {
            databaseId: s.db,
            rowIds: [late.row],
            set: { [s.status.id]: late.name },
          };
          await s.upload("database.setValues", input, late.madeAt);
          const now = (await list()).find((o) => o.id === late.id);
          if (now && !undoes) expect(s.value(late.row)).toBe(now.name);
          break;
        }
        case 6:
          if (
            await allowed(person.database.addOption({ propertyId: s.status.id, option: { name } }))
          )
            meant.add(optionKey(name));
          break;
        case 7: {
          const filter = { type: "condition", propertyId: "Status", op: "eq", value: option.name };
          const update = [{ view: "Open", config: { filter: filter as FilterNode } }];
          await ops.database.changeViews({ databaseId: s.db, update });
          break;
        }
        default: {
          const scope = pick(["person", "agent"]);
          await allowed(s.runtime.history.undo(scope));
          // No undo takes an option from under what names it, but a later one may put such a name back.
          const names = new Set((await list()).map((o) => o.name));
          const gone = options.map((o) => o.name).filter((each) => !names.has(each));
          const held = [...rows.map((id) => s.value(id)), await s.filterValue()];
          expect({ seed, step, held: gone.filter((each) => held.includes(each)) }).toEqual({
            seed,
            step,
            held: [],
          });
          for (const each of gone) dropped.add(each);
        }
      }

      const names = (await list()).map((o) => o.name);
      const keys = names.map(optionKey);
      const twice = keys.filter((key, i) => keys.indexOf(key) !== i && !meant.has(key));
      const known = new Set([...names, ...dropped, undefined]);
      const unknown = [...rows.map((id) => s.value(id)), await s.filterValue()].filter(
        (value) => !known.has(value as string),
      );
      expect({ seed, step, twice, unknown }).toEqual({ seed, step, twice: [], unknown: [] });
    }
  }

  it("leave no option twice, and no value or filter without one", async () => {
    for (let seed = 1; seed <= RUNS; seed++) await play(seed, seed % 2 === 0);
  });
});
