import type { Backend, TransactionOps } from "@lydie/plugin-api";
import {
  parseDateValue,
  sameOwner,
  statusGroupOf,
  TASKS_OWNER,
  TASKS_PLAN,
  todayIso,
} from "@lydie/plugin-api/databases";
import type {
  DatabaseDefinition,
  DatabaseProperty,
  DatabaseSummaryRow,
  DatabaseViewParams,
} from "@lydie/plugin-api/databases";

type Role = "status" | "due" | "priority" | "completed";

// The oldest one with the marker, as `database.ensureOwned` picks it.
export function tasksCollection(list: readonly DatabaseSummaryRow[]): DatabaseSummaryRow | null {
  return (
    list
      .filter((d) => sameOwner(d.config.owner, TASKS_OWNER))
      .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0] ??
    null
  );
}

export function propertyFor(definition: DatabaseDefinition, role: Role): DatabaseProperty | null {
  const id = definition.database.config.owner?.roles[role];
  return definition.properties.find((p) => p.id === id) ?? null;
}

const completeOptions = (status: DatabaseProperty | null) =>
  (status?.config.options ?? []).filter((o) => statusGroupOf(o) === "complete");

// Every setting that could hide or regroup tasks is given, so the saved view it runs over (which
// people may change in the collection) does not decide what the page lists.
export function openTasksParams(definition: DatabaseDefinition): DatabaseViewParams {
  const status = propertyFor(definition, "status");
  const due = propertyFor(definition, "due");
  const done = completeOptions(status).map((o) => o.name);
  return {
    databaseId: definition.database.id,
    view: {
      type: "list",
      config: {
        filter:
          status && done.length > 0
            ? { type: "condition", propertyId: status.id, op: "notIn", value: done }
            : null,
        sorts: due ? [{ propertyId: due.id, direction: "asc" }] : [],
        groupBy: null,
        subGroupBy: null,
        limit: null,
      },
    },
  };
}

export function isOverdue(due: unknown, today: string): boolean {
  const parts = parseDateValue(due);
  return parts !== null && (parts.end ?? parts.start).slice(0, 10) < today;
}

const ensure = (ops: TransactionOps, workspaceId: string) =>
  ops.database.ensureOwned({ workspaceId, owner: TASKS_OWNER, plan: TASKS_PLAN });

const isWhole = (definition: DatabaseDefinition) =>
  (["status", "due", "priority", "completed"] as const).every((role) =>
    propertyFor(definition, role),
  );

// `trashedId`: the collection is in the trash, and nothing was added.
export async function addTask(
  backend: Backend,
  definition: DatabaseDefinition | null,
  title: string,
  scope: string,
): Promise<{ trashedId: string | null }> {
  let databaseId = definition?.database.id;
  if (!definition || !isWhole(definition)) {
    // Off the undo stack: undoing the first task takes the task back, not the collection.
    const owned = await backend.transaction(
      "Set up tasks",
      (ops) => ensure(ops, backend.info.workspaceId),
      { history: false },
    );
    databaseId = owned.definition.database.id;
    if (owned.state === "trashed") return { trashedId: databaseId };
  }
  await backend.transaction(
    "Add task",
    (ops) => ops.database.createRow({ databaseId: databaseId!, title }),
    { scope },
  );
  return { trashedId: null };
}

export function completeTask(
  backend: Backend,
  definition: DatabaseDefinition,
  taskId: string,
  scope: string,
): Promise<void> {
  return backend.transaction(
    "Complete task",
    async (ops) => {
      const whole = isWhole(definition)
        ? definition
        : (await ensure(ops, backend.info.workspaceId)).definition;
      const status = propertyFor(whole, "status");
      const completed = propertyFor(whole, "completed");
      const done = completeOptions(status)[0];
      if (!status || !done) throw new Error("The status has no option in its Complete group.");
      await ops.database.setValues({
        databaseId: whole.database.id,
        rowIds: [taskId],
        set: { [status.id]: done.name, ...(completed ? { [completed.id]: todayIso() } : {}) },
      });
    },
    { scope },
  );
}

// Undoing the first task clears the collection's marker before it goes to the trash, so
// restoring it also marks it again.
export function restoreTasks(backend: Backend, id: string, scope: string): Promise<void> {
  return backend.transaction(
    "Restore Tasks",
    async (ops) => {
      await ops.doc.restore({ id });
      await ensure(ops, backend.info.workspaceId);
    },
    { scope },
  );
}
