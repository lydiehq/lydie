# AGENTS.md - @lydie/plugin-tasks

Built-in plugin: a page for the person's tasks, kept in a collection the plugin owns (LYD-712). Off
until turned on in Settings → Plugins (`optIn`). Not out yet: `adminOnly`, so only Lydie admins get it, and its
row in the sidebar shows the Admin badge.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`client/scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Data only through the plugin API (`useQuery`, `useViewRows`, `backend.transaction`); no SQL, no
  filesystem.
- Every user-visible action is an operation defined with `defineOperation` in `@lydie/contract`.
- Select elements in tests by role, label or test id, never by styling classes.
- **Bind to the marker, never to names.** The collection is found by `config.owner`
  (`tasksCollection`), its properties by `owner.roles` (`propertyFor`), a status by its option's
  group. People may rename all of them.
- **Tasks are private.** The collection counts only where it stands in the person's private section
  (`ownedBy`, LYD-767): one a colleague shares, or one moved to a teamspace, is an ordinary collection
  in the tree, and the next task makes a private one.
- **Nothing is made before the first task.** Turning the plugin on or opening the page writes nothing.
- A task is an ordinary page of the collection. Turning the plugin off or trashing the collection
  loses nothing.

## What it does

Registers the page `/tasks`, its row under Home (`ctx.navigation`) and the command "Go to tasks"
(`tasks.open`, without a shortcut: G T is the trash's). The view loads lazily (`index.tsx`), since the
shared value views are not in the startup chunk.

- **Add box**: Enter adds a task and keeps the focus. `database.ensureOwned` (with the contract's
  `TASKS_PLAN`) runs first when there is no collection or a role has lost its property, as a step of
  its own that is not on the undo stack: undoing the first task takes back the task, and the
  collection stays.
- **Open tasks**: an ad-hoc view of the collection, live: every task whose status is not an option of
  the `complete` group (no status counts as open), by due date with undated ones last, then in the
  collection's order. The collection's own filter applies too, its saved views do not. A due date
  that has passed is red.
- **Ticking** sets the first `complete` option and today as `completed`, one undo step on the tab's
  scope.
- **In the trash**: "Restore" in place of the list. The page looks for the id `ensureOwned` derives
  (`ownedId`); a collection someone marked themselves is known to be in the trash only once
  `ensureOwned` answers `trashed` to an added task.
- **•••**: "Open as collection", and "Show in page tree" (`owner.hidden`).

## Not done

Natural-language entry ("tomorrow p1"), Today, Upcoming and projects, repeats, reminders, completed
tasks, editing a due date or priority in the row, `task.add` and `task.complete` operations (API, MCP,
CLI), the phone, and virtualising the list.

## Tests

`bun test`: `src/TasksView.test.tsx`, the page against a fake backend that records what each
transaction runs.
