// Two people at one workspace, one of whom undoes. An undo takes back what its own change did, or is
// refused: it never replaces a value the other one wrote after that change.
import { isStoredType, operations } from "@lydie/contract";
import type { AnyOperation, OperationId, PropertyType } from "@lydie/contract";

import { plain } from "../../src/places.ts";
import { sameJson } from "../recording.ts";
import type { Action, Row, State } from "../recording.ts";
import { OTHER_USER } from "../seeds.ts";
import { nameOf, start } from "./compare.ts";
import type { Case, Failure, Run, Side, Source } from "./compare.ts";
import { createLeft } from "./left.ts";

// Every value people can write, by what it is a value of.
function cells(state: Required<State>): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const put = (row: Row, fields: readonly string[]) => {
    for (const field of fields) out.set(`${String(row.id)} ${field}`, row[field]);
  };
  for (const doc of state.documents) {
    put(doc, ["title", "parentId", "sortKey"]);
    for (const [key, value] of Object.entries(doc.properties as Row))
      out.set(`${String(doc.id)} value ${key}`, value);
  }
  for (const body of state.bodies) out.set(`${String(body.id)} text`, body.markdown);
  for (const { id, config } of state.databases)
    for (const [key, value] of Object.entries(config as Row))
      out.set(`${String(id)} ${key}`, value);
  for (const property of state.properties)
    put(property, ["name", "type", "key", "config", "sortKey"]);
  for (const view of state.views) {
    put(view, ["name", "type", "sortKey"]);
    for (const [key, value] of Object.entries(view.config as Row))
      out.set(`${String(view.id)} view ${key}`, value);
  }
  for (const thread of state.threads) {
    put(thread, ["body", "anchor"]);
    out.set(`${String(thread.id)} resolved`, Boolean(thread.resolvedAt));
  }
  for (const workspace of state.workspaces) put(workspace, ["name", "slug"]);
  // Nothing and null are the same.
  for (const [cell, value] of out) if (value === null || value === undefined) out.delete(cell);
  return out;
}

const ROWS = ["documents", "properties", "views", "threads", "databases", "attachments"] as const;

// Got another sort key to make room beside it, which leaves its stamp: nobody worked on it.
const madeRoom = (was: Row | undefined, row: Row): boolean =>
  was !== undefined &&
  !sameJson(was.sortKey, row.sortKey) &&
  sameJson({ ...was, sortKey: null }, { ...row, sortKey: null });

// The rows a step changed, and of them those it trashed and those it brought back.
function rowsChanged(before: Required<State>, after: Required<State>) {
  const changed: string[] = [];
  const trashed: string[] = [];
  const back = new Set<string>();
  const roomy = new Set<string>();
  for (const table of ROWS) {
    const old = new Map(before[table].map((row) => [row.id, row]));
    for (const row of after[table]) {
      const was = old.get(row.id);
      if (sameJson(was, row)) continue;
      if (madeRoom(was, row)) {
        roomy.add(`${String(row.id)} sortKey`);
        continue;
      }
      // Saved again as it was: only its stamp is new. A page's says that its text may be.
      const { updatedAt = null, updatedBy = null } = row;
      if (
        was &&
        table !== "documents" &&
        // An editor keeps a comment on its passage while someone writes there.
        sameJson(
          { ...was, updatedAt, updatedBy, anchor: null },
          { ...row, updatedAt, updatedBy, anchor: null },
        )
      )
        continue;
      changed.push(`${table} ${String(row.id)}`);
      if (row.deletedAt && !was?.deletedAt) trashed.push(`${table} ${String(row.id)}`);
      if (was?.deletedAt && !row.deletedAt) back.add(String(row.id));
    }
    const left = new Set(after[table].map((row) => row.id));
    for (const id of old.keys()) if (!left.has(id)) changed.push(`${table} ${String(id)}`);
  }
  return { changed, trashed, back, roomy };
}

// A key renamed takes the values along: one that is still among the page's is not lost.
function isKept(cell: string, value: unknown, after: ReadonlyMap<string, unknown>): boolean {
  const [id, kind] = cell.split(" ");
  if (kind !== "value") return false;
  return [...after].some(([name, v]) => name.startsWith(`${id} value `) && sameJson(v, value));
}

// What a property or a view says, whoever wrote it when.
function partIn(row: string, state: Required<State>): string | null {
  const [table, id] = row.split(" ");
  if (table !== "properties" && table !== "views") return null;
  const part = state[table].find((each) => each.id === id);
  if (!part) return null;
  const { updatedAt: _, updatedBy: __, ...said } = part;
  return JSON.stringify(plain(said));
}

// What is in a page: its files, comments, properties and views.
function inside(row: string, state: Required<State>): string[] {
  const [table, id] = row.split(" ");
  if (table !== "documents") return [];
  // Those of a collection that is in the trash itself are there already.
  const isGone = state.databases.some((database) => database.id === id && database.deletedAt);
  return ROWS.flatMap((each) =>
    (state[each] as Row[])
      .filter(
        (part) =>
          !part.deletedAt && (part.documentId === id || (part.databaseId === id && !isGone)),
      )
      .map((part) => `${each} ${String(part.id)}`),
  );
}

// The cells of a property's column that hold something, by the property.
function columnOf(row: string, state: Required<State>): (readonly [string, string])[] {
  const property = state.properties.find((p) => row === `properties ${String(p.id)}`);
  if (!property || property.type === "uniqueId" || !isStoredType(property.type as PropertyType))
    return [];
  return state.documents.flatMap((doc) => {
    const value = (doc.properties as Row)[String(property.key)];
    const isEmpty = value === undefined || value === null || value === "" || sameJson(value, []);
    return doc.parentId === property.databaseId && !doc.deletedAt && !isEmpty
      ? [[String(property.id), `${String(doc.id)} value ${String(property.key)}`] as const]
      : [];
  });
}

// A number typed over one that a new ID property gave out goes with the property: the two cannot be told apart.
function isNumbered(cell: string, value: unknown, world: Required<State>): boolean {
  const [, kind, ...key] = cell.split(" ");
  return (
    kind === "value" &&
    Number.isInteger(value) &&
    world.properties.some((p) => p.type === "uniqueId" && p.key === key.join(" "))
  );
}

const undoable = (action: Action) =>
  (action.do === "execute" ? [action] : action.do === "transaction" ? action.operations : []).every(
    (call) => (operations[call.operation as OperationId] as AnyOperation).undo === "inverse",
  );

export async function runInterleaved(
  side: Side,
  setting: Pick<Case, "mode" | "seed">,
  source: Source,
  isKnown: (failure: Failure) => boolean = () => false,
): Promise<Run> {
  const player = await start(side, setting);
  const actions: Action[] = [];
  let world = await player.state();
  let now = cells(world);
  // Cells whose value is the other person's, and all those the one who undoes has written there: one put
  // back by the other is what that one's undo may take.
  const theirs = new Set<string>();
  // When each cell was last written by the other one, and when a property last came to be.
  const writtenAt = new Map<string, number>();
  const madeAt = new Map<string, number>();
  const mine = new Map<string, Set<string>>();
  const isMyValue = (cell: string, value: unknown) =>
    mine.get(cell)?.has(JSON.stringify(plain(value))) === true;
  const wrote = (cell: string, value: unknown) =>
    void mine.set(cell, (mine.get(cell) ?? new Set()).add(JSON.stringify(plain(value))));
  // Rows the other one has written to. Trashing one, or bringing it back, is to have seen that.
  const touched = new Set<string>();
  // What the other one had written, where the folder has made something else of it.
  const untidied = new Map<string, unknown>();
  const asMine = new Map<string, string | null>();
  const left = createLeft();
  let alone = true;
  for (let step = 0; ; step++) {
    const action = source(world, step);
    if (!action) return { actions, failure: null };
    actions.push(action);
    const undoing = action.do === "undo" || action.do === "redo";
    const { error } = await player.step(action);
    const next = await player.state();
    const after = cells(next);
    // Putting a change in order is neither one's: who wrote a value stays who did.
    const isTidying = "as" in action && action.as?.tidies === true;
    const other = !isTidying && "as" in action && action.as?.actor !== undefined;
    const changed = [...new Set([...now.keys(), ...after.keys()])].filter(
      (cell) => !sameJson(now.get(cell), after.get(cell)),
    );
    const rows = rowsChanged(world, next);
    const isNew = (cell: string, value: unknown) =>
      isNumbered(cell, value, world) ||
      // Of a page that goes with it: whether it may is asked below.
      rows.trashed.includes(`documents ${cell.split(" ")[0]!}`) ||
      // A page whose parent is in the trash comes back at the top level.
      (rows.back.has(cell.split(" ")[0]!) && /(parentId|sortKey)$/.test(cell));
    const replaced = left.note(
      { isUndo: undoing, isTidying, madeRoom: rows.roomy },
      [world, now],
      [next, after],
      isNew,
    );
    if (undoing) {
      const lost = changed.find(
        (cell) =>
          theirs.has(cell) &&
          !(untidied.has(cell) && sameJson(untidied.get(cell), after.get(cell))) &&
          !isKept(cell, now.get(cell), after) &&
          !isNew(cell, now.get(cell)),
      );
      const trashed = rows.trashed.find((row) =>
        [row, ...inside(row, next)].some((each) => touched.has(each)),
      );
      const emptied = rows.trashed
        .filter((row) => row.startsWith("properties "))
        .flatMap((row) => columnOf(row, next))
        .find(
          ([property, name]) =>
            theirs.has(name) && writtenAt.get(name)! > (madeAt.get(property) ?? 0),
        );
      const what =
        error && alone
          ? `refused: ${error.message ?? error.code}`
          : lost
            ? `${lost.replace(/^\S+ /, "")}: was ${JSON.stringify(now.get(lost))}, by the other, now ${JSON.stringify(after.get(lost))}`
            : trashed
              ? `trashed: ${trashed}`
              : emptied
                ? `a property with a value in it: ${emptied[1].replace(/^\S+ /, "")}`
                : replaced;
      if (what) {
        const failure: Failure = { kind: "taken", step, operation: nameOf(action), what };
        if (!isKnown(failure)) return { actions, failure };
      }
    }
    for (const { id, deletedAt } of next.properties as Row[])
      if (!deletedAt && !world.properties.some((p) => p.id === id && !p.deletedAt))
        madeAt.set(String(id), step);
    if (isTidying) {
      for (const cell of changed)
        if (theirs.has(cell)) untidied.set(cell, now.get(cell));
        else wrote(cell, after.get(cell));
      world = next;
      now = after;
      continue;
    }
    // The workspace's own things made anew (a purge) are nobody's to undo.
    if (rows.changed.length + changed.length > 0 && (other || !undoable(action))) alone = false;
    if (!other) for (const row of rows.changed) asMine.delete(row);
    if (!other)
      for (const row of rows.changed)
        if (rows.trashed.includes(row) || rows.back.has(row.split(" ")[1]!))
          for (const each of inside(row, next)) touched.delete(each);
    if (other)
      for (const row of rows.changed) {
        // A property or view that is as it was before the other one came is nobody's work.
        if (!asMine.has(row)) asMine.set(row, partIn(row, world));
        const part = asMine.get(row);
        if (part && part === partIn(row, next)) touched.delete(row);
        else touched.add(row);
      }
    else if (!undoing)
      for (const row of rows.changed)
        if (rows.trashed.includes(row) || rows.back.has(row.split(" ")[1]!)) touched.delete(row);
    // A key the other one renamed takes my value along, and it stays mine.
    const moved = new Map(
      changed.flatMap((cell) =>
        cell.includes(" value ") && !after.has(cell) && !theirs.has(cell)
          ? [[`${cell.split(" ")[0]!} ${JSON.stringify(now.get(cell))}`, cell] as const]
          : [],
      ),
    );
    for (const cell of changed) {
      const value = after.get(cell);
      if (rows.roomy.has(cell)) {
        if (!theirs.has(cell)) wrote(cell, value);
        continue;
      }
      const isMine = moved.has(`${cell.split(" ")[0]!} ${JSON.stringify(value)}`);
      if (other && !isMine && !isMyValue(cell, value)) {
        theirs.add(cell);
        writtenAt.set(cell, step);
      } else {
        theirs.delete(cell);
        wrote(cell, value);
      }
    }
    world = next;
    now = after;
  }
}
