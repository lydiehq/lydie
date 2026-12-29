// Two people at one workspace, one of whom undoes. An undo takes back what its own change did, or is
// refused: it never replaces a value the other one wrote after that change.
import { operations } from "@lydie/contract";
import type { AnyOperation, OperationId } from "@lydie/contract";

import { plain } from "../../src/undo-guard.ts";
import { sameJson } from "../recording.ts";
import type { Action, Row, State } from "../recording.ts";
import { OTHER_USER } from "../seeds.ts";
import { nameOf, start } from "./compare.ts";
import type { Case, Failure, Run, Side, Source } from "./compare.ts";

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

// The rows a step changed, and of them those it trashed and those it brought back.
function rowsChanged(before: Required<State>, after: Required<State>) {
  const changed: string[] = [];
  const trashed: string[] = [];
  const back = new Set<string>();
  for (const table of ROWS) {
    const old = new Map(before[table].map((row) => [row.id, row]));
    for (const row of after[table]) {
      const was = old.get(row.id);
      if (sameJson(was, row)) continue;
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
  return { changed, trashed, back };
}

// A key renamed takes the values along: one that is still among the page's is not lost.
function isKept(cell: string, value: unknown, after: ReadonlyMap<string, unknown>): boolean {
  const [id, kind] = cell.split(" ");
  if (kind !== "value") return false;
  return [...after].some(([name, v]) => name.startsWith(`${id} value `) && sameJson(v, value));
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
  const mine = new Map<string, Set<string>>();
  const isMyValue = (cell: string, value: unknown) =>
    mine.get(cell)?.has(JSON.stringify(plain(value))) === true;
  const wrote = (cell: string, value: unknown) =>
    void mine.set(cell, (mine.get(cell) ?? new Set()).add(JSON.stringify(plain(value))));
  // Rows the other one has written to. Trashing one, or bringing it back, is to have seen that.
  const touched = new Set<string>();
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
    if (undoing) {
      const lost = changed.find(
        (cell) =>
          theirs.has(cell) &&
          !isKept(cell, now.get(cell), after) &&
          !isNumbered(cell, now.get(cell), world) &&
          // A page whose parent is in the trash comes back at the top level.
          !(rows.back.has(cell.split(" ")[0]!) && /(parentId|sortKey)$/.test(cell)),
      );
      const trashed = rows.trashed.find((row) => touched.has(row));
      const what =
        error && alone
          ? `refused: ${error.message ?? error.code}`
          : lost
            ? `${lost.replace(/^\S+ /, "")}: was ${JSON.stringify(now.get(lost))}, by the other, now ${JSON.stringify(after.get(lost))}`
            : trashed
              ? `trashed: ${trashed}`
              : null;
      if (what) {
        const failure: Failure = { kind: "taken", step, operation: nameOf(action), what };
        if (!isKnown(failure)) return { actions, failure };
      }
    }
    if (isTidying) {
      for (const cell of changed) if (!theirs.has(cell)) wrote(cell, after.get(cell));
      world = next;
      now = after;
      continue;
    }
    // The workspace's own things made anew (a purge) are nobody's to undo.
    if (rows.changed.length + changed.length > 0 && (other || !undoable(action))) alone = false;
    if (other) for (const row of rows.changed) touched.add(row);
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
      const isMine = moved.has(`${cell.split(" ")[0]!} ${JSON.stringify(value)}`);
      if (other && !isMine && !isMyValue(cell, value)) theirs.add(cell);
      else {
        theirs.delete(cell);
        wrote(cell, value);
      }
    }
    world = next;
    now = after;
  }
}
