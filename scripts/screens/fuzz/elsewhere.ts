// What happens to a screen that nobody does on it: another device writes, sync brings rows, who may do what
// changes, and the store or the server is slow or fails.
import type { Personal, Script, Step } from "@lydie/contract/screens";

import type { Random } from "../../../packages/runtime/conformance/fuzz/random.ts";
import type { Watch } from "../harness.ts";
import { WORKSPACE } from "../written.ts";

type Row = Record<string, unknown>;
const id = (row: Row) => String(row.id);
const TITLES = ["Trip", "Untitled", "Zebra", "tent", "", "Ünïcode", "A long title ".repeat(12)];
const TIMES = ["2027-01-05T11:00:00.000Z", "2027-01-05T11:59:00.000Z", "2026-12-01T08:00:00.000Z"];

const change = (operation: string, input: object): Step => ({ do: "change", operation, input });
const synced = (table: string, row: string, set: object) => change("sync", { table, id: row, set });

export async function elsewhere(
  random: Random,
  { rows }: Pick<Watch, "rows">,
  script: Pick<Script, "context">,
  count: number,
): Promise<Step> {
  const pages = await rows("SELECT id, parent_id, title, deleted_at FROM documents ORDER BY id");
  const properties = await rows(
    "SELECT id, database_id, type FROM database_properties WHERE deleted_at IS NULL ORDER BY id",
  );
  const views = await rows("SELECT id FROM database_views WHERE deleted_at IS NULL ORDER BY id");
  const said = await rows(
    "SELECT id, document_id, parent_id, resolved_at FROM threads ORDER BY id",
  );
  const isHosted = script.context.hosted === true;
  const newId = `00000000-0000-7000-b000-${count.toString(16).padStart(12, "0")}`;
  const made = change("doc.create", {
    workspaceId: WORKSPACE,
    id: newId,
    title: random.pick(TITLES) || "New",
    parentId: random.chance(0.4) && pages.length > 0 ? id(random.pick(pages)) : null,
  });
  if (pages.length === 0) return made;
  const page = id(random.pick(pages));
  const choices: [number, () => Step][] = [
    [2, () => made],
    [2, () => change("doc.rename", { id: page, title: random.pick(TITLES) || "x" })],
    [3, () => change("doc.delete", { id: page })],
    [2, () => change("doc.restore", { id: page })],
    [1, () => change("doc.purge", { id: page })],
    [
      2,
      () =>
        change("doc.move", {
          id: page,
          parentId: random.chance(0.5) ? null : id(random.pick(pages)),
        }),
    ],
    [1, () => change("doc.setProperties", { id: page, set: { icon: "⛺", cover: "sand" } })],
    [
      1,
      () => change(random.chance(0.5) ? "favorite.add" : "favorite.remove", { documentId: page }),
    ],
  ];
  if (properties.length > 0) {
    const property = random.pick(properties);
    const value = { number: 7, checkbox: true, date: "2027-01-06", person: ["u1"] }[
      String(property.type)
    ];
    const inIt = pages.filter((each) => each.parent_id === property.database_id);
    if (value !== undefined && inIt.length > 0)
      choices.push([
        5,
        () =>
          change("database.setValues", {
            databaseId: property.database_id,
            rowIds: [id(random.pick(inIt))],
            set: { [id(property)]: value },
          }),
      ]);
    choices.push([1, () => change("database.deleteProperty", { id: id(property) })]);
    choices.push([
      1,
      () => change("database.renameProperty", { id: id(property), name: "Other name" }),
    ]);
  }
  if (views.length > 0 && properties.length > 0) {
    const propertyId = id(random.pick(properties));
    const patch = random.pick<Personal | null>([
      null,
      { filter: null },
      { filter: { type: "condition", propertyId, op: "isNotEmpty" } },
      { sorts: [{ propertyId, direction: "desc" }] },
      { groupBy: { propertyId, direction: "asc" } },
      { groupBy: null },
      { columns: [{ propertyId, visible: false }] },
    ]);
    choices.push([3, () => ({ do: "arrange", view: id(random.pick(views)), patch })]);
  }
  if (views.length > 1)
    choices.push([1, () => change("database.deleteView", { id: id(random.pick(views)) })]);
  if (isHosted) {
    const level = random.pick(["view", "comment", "edit", "full"]);
    choices.push([
      4,
      () =>
        synced("access_scope_members", `scope-${page}`, {
          workspace_id: WORKSPACE,
          scope_id: `scope-${page}`,
          level,
        }),
    ]);
    const roots = said.filter((each) => !each.parent_id);
    choices.push([
      3,
      () =>
        synced("threads", newId, {
          workspace_id: WORKSPACE,
          document_id: page,
          parent_id: random.chance(0.5) && roots.length > 0 ? id(random.pick(roots)) : null,
          kind: "comment",
          body: random.pick(["Which day?", "Friday"]),
          created_at: random.pick(TIMES),
          updated_at: random.pick(TIMES),
          created_by: random.pick(["u1", "u2", "agent:claude-code:s1:u2"]),
        }),
    ]);
    if (said.length > 0) {
      const thread = id(random.pick(said));
      choices.push([
        2,
        () => synced("threads", thread, { resolved_at: random.chance(0.5) ? TIMES[0] : null }),
      ]);
      choices.push([
        2,
        () => synced("threads", thread, { deleted_at: random.chance(0.6) ? TIMES[0] : null }),
      ]);
    }
  }
  return random.weighted(choices)();
}

const SYNC = {
  state: "synced",
  pendingOperations: 0,
  rejected: 0,
  outdated: false,
  awaitingFirstSync: false,
};

// Who looks and what the device knows, where the screen's context has it.
export function otherwise(random: Random, { context }: Pick<Script, "context">): Step | null {
  const sets: Record<string, unknown>[] = [];
  const has = (key: string) => key in context;
  if (has("canEdit")) sets.push({ canEdit: false }, { canEdit: true });
  if (has("today")) sets.push({ today: "2027-01-06" });
  if (has("names")) sets.push({ names: { u1: "Ada L.", u2: "Bo" } });
  if (has("unread") && context.unread !== null) sets.push({ unread: 3 }, { unread: 100 });
  if (has("outdated")) sets.push({ outdated: true }, { outdated: false });
  if (has("notifications")) sets.push({ notifications: "off" }, { notifications: "on" });
  if (has("sync") && context.sync !== null)
    sets.push(
      { sync: SYNC },
      { sync: { ...SYNC, state: "offline", pendingOperations: 2 } },
      { sync: { ...SYNC, rejected: 1 } },
    );
  if (has("kept")) sets.push({ kept: [{ documentId: "d9", text: "Kept later" }] });
  if (has("account") && has("kept")) {
    const account = { id: "u1", email: "ada@example.com" };
    sets.push(
      { account: { ...account, status: "expired" } },
      { account: { ...account, status: "signed-in" } },
    );
  }
  return sets.length > 0 ? { do: "context", set: random.pick(sets) } : null;
}
