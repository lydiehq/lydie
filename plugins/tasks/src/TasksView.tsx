import {
  docPath,
  PageLink,
  useApp,
  useAsyncAction,
  useBackend,
  useOps,
  useQuery,
  useWorkspace,
} from "@lydie/plugin-api";
import type { AppApi, ViewProps } from "@lydie/plugin-api";
import {
  isEmptyValue,
  ownedId,
  PropertyValueView,
  rowValue,
  TASKS_OWNER,
  todayIso,
  useDatabase,
  useViewRows,
} from "@lydie/plugin-api/databases";
import type { DatabaseDefinition, ViewRow } from "@lydie/plugin-api/databases";
import {
  Button,
  Checkbox,
  EmptyState,
  ErrorState,
  focusRingInsetClass,
  Input,
  LoadingState,
  Menu,
  MenuItem,
  MenuSection,
  MenuSeparator,
  MenuTrigger,
  More1Regular,
  Table2Regular,
} from "@lydie/plugin-api/ui";
import { useState } from "react";

import {
  addTask,
  completeTask,
  isOverdue,
  openTasksParams,
  propertyFor,
  restoreTasks,
  tasksCollection,
} from "./tasks.ts";

const notifyError = (app: AppApi, title: string) => (error: unknown) =>
  app.notify({
    title,
    description: error instanceof Error ? error.message : String(error),
    kind: "error",
  });

export function TasksView({ tab }: ViewProps) {
  const app = useApp();
  const backend = useBackend();
  const { workspaceId } = useWorkspace();
  const [draft, setDraft] = useState("");
  const [today, setToday] = useState(todayIso);
  // One the derived id does not find: a collection someone marked, then put in the trash.
  const [refusedId, setRefusedId] = useState<string | null>(null);

  const list = useQuery("database.list", { workspaceId });
  const { userId } = backend.info;
  const collection = tasksCollection(userId, list.data);
  const { definition } = useDatabase(collection?.id ?? null);
  const missing = !list.isLoading && !collection;
  const absent = useQuery(
    "doc.get",
    missing ? { id: refusedId ?? ownedId(workspaceId, userId, TASKS_OWNER, "database") } : null,
  );
  const page = missing ? absent.data[0]?.document : undefined;
  const trashedId = page?.deletedAt ? page.id : null;

  const add = () => {
    const title = draft.trim();
    if (!title) return;
    setDraft("");
    const putBack = () => setDraft((now) => now || title);
    addTask(backend, definition, title, tab.id).then(
      ({ trashedId: refused }) => {
        setRefusedId(refused);
        if (refused) putBack();
      },
      (error: unknown) => {
        putBack();
        notifyError(app, "Could not add the task")(error);
      },
    );
  };

  const restore = useAsyncAction((id: string) =>
    restoreTasks(backend, id, tab.id).catch(notifyError(app, "Could not restore Tasks")),
  );

  return (
    <div
      className="mx-auto flex min-h-0 w-full max-w-[720px] grow flex-col gap-3 px-6 pt-10"
      data-testid="tasks-view"
    >
      <div className="flex h-7 items-center gap-2">
        <h1 className="grow text-lg font-medium text-gray-900">Tasks</h1>
        {definition && <TasksMenu definition={definition} />}
      </div>
      {trashedId ? (
        <EmptyState
          title="Tasks is in the trash"
          action={
            <Button
              size="sm"
              variant="secondary"
              isPending={restore.pending}
              onPress={() => void restore.run(trashedId)}
            >
              Restore
            </Button>
          }
        />
      ) : (
        <>
          <Input
            aria-label="Add a task"
            placeholder="Add a task"
            maxLength={255}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onFocus={() => setToday(todayIso())}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              add();
            }}
            className="shrink-0 grow-0"
          />
          <div className="min-h-0 grow overflow-y-auto pb-8">
            {list.error ? (
              <ErrorState error={list.error} />
            ) : definition ? (
              <OpenTasks definition={definition} today={today} scope={tab.id} />
            ) : list.isLoading || collection || absent.isLoading ? (
              <LoadingState />
            ) : (
              <Quiet>Add your first task above</Quiet>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Quiet({ children }: { children: string }) {
  return <p className="px-3 py-2 text-sm text-gray-500">{children}</p>;
}

function OpenTasks({
  definition,
  today,
  scope,
}: {
  definition: DatabaseDefinition;
  today: string;
  scope: string;
}) {
  const { rows, isLoading, error } = useViewRows(openTasksParams(definition));
  if (error) return <ErrorState error={error} />;
  if (isLoading) return <LoadingState />;
  if (rows.length === 0) return <Quiet>Nothing to do</Quiet>;
  return (
    <ul aria-label="Open tasks">
      {rows.map((row) => (
        <TaskRow key={row.id} row={row} definition={definition} today={today} scope={scope} />
      ))}
    </ul>
  );
}

function TaskRow({
  row,
  definition,
  today,
  scope,
}: {
  row: ViewRow;
  definition: DatabaseDefinition;
  today: string;
  scope: string;
}) {
  const app = useApp();
  const backend = useBackend();
  const complete = useAsyncAction(() =>
    completeTask(backend, definition, row.id, scope).catch(
      notifyError(app, "Could not complete the task"),
    ),
  );
  const title = row.title || "Untitled";
  const due = propertyFor(definition, "due");
  const dueValue = due && rowValue(due, row);
  const priority = propertyFor(definition, "priority");
  const priorityValue = priority && rowValue(priority, row);
  const overdue = isOverdue(dueValue, today);
  return (
    <li className="flex min-h-9 items-center gap-2.5 rounded-lg px-3 hover:bg-gray-950/3">
      <Checkbox
        aria-label={`Complete ${title}`}
        isSelected={complete.pending}
        onChange={() => void complete.run()}
        className="shrink-0 [&>div]:rounded-full"
      />
      <PageLink
        path={docPath(row.id)}
        title={row.title}
        className={`min-w-0 grow truncate rounded-md py-1.5 text-sm text-gray-900 ${focusRingInsetClass}`}
      >
        {title}
      </PageLink>
      {due && !isEmptyValue(dueValue) && (
        <span
          title={overdue ? "Overdue" : due.name}
          className={`flex shrink-0 text-xs ${overdue ? "text-red-600" : "text-gray-500"}`}
        >
          <PropertyValueView property={due} value={dueValue} />
        </span>
      )}
      {priority && !isEmptyValue(priorityValue) && (
        <span title={priority.name} className="flex shrink-0">
          <PropertyValueView property={priority} value={priorityValue} />
        </span>
      )}
    </li>
  );
}

const IN_TREE = "in-tree";

function TasksMenu({ definition }: { definition: DatabaseDefinition }) {
  const app = useApp();
  const ops = useOps();
  const { id, config } = definition.database;
  const owner = config.owner;
  if (!owner) return null;
  return (
    <MenuTrigger>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Tasks options"
        className="shrink-0 text-gray-950/45 hover:text-gray-700"
      >
        <More1Regular className="size-4" />
      </Button>
      <Menu placement="bottom end" popoverClassName="min-w-[220px]">
        <MenuItem id="open" icon={<Table2Regular />} onAction={() => app.openDoc(id)}>
          Open as collection
        </MenuItem>
        <MenuSeparator />
        <MenuSection
          aria-label="Page tree"
          selectionMode="multiple"
          selectedKeys={owner.hidden ? [] : [IN_TREE]}
          onSelectionChange={(keys) => {
            const shown = keys === "all" || keys.has(IN_TREE);
            ops.database
              .setOwner(
                { id, owner: { ...owner, hidden: !shown } },
                { label: shown ? "Show Tasks in page tree" : "Hide Tasks from page tree" },
              )
              .catch(notifyError(app, "Could not change the page tree"));
          }}
        >
          <MenuItem id={IN_TREE} indicator="switch">
            Show in page tree
          </MenuItem>
        </MenuSection>
      </Menu>
    </MenuTrigger>
  );
}
