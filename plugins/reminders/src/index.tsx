import {
  definePlugin,
  docPath,
  PageLink,
  useActiveTab,
  useApp,
  useOps,
  useQuery,
  useShortcut,
  useWorkspace,
} from "@lydie/plugin-api";
import type { AppApi, Reminder } from "@lydie/plugin-api";
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  Menu,
  MenuItem,
  MenuTrigger,
  sidebarItemStyles,
  TimeRegular,
  WithTooltip,
} from "@lydie/plugin-api/ui";
import { memo, useEffect, useRef, useState } from "react";

import { fromNow, nextDue, snoozeEdits, snoozesAt, splitByDue } from "./reminders.ts";

const PATH = "/reminders";

// The reminders, and the time: it moves on when the next one comes due, so what is due is right
// without a ticking clock.
function useReminders() {
  const workspace = useWorkspace();
  const query = useQuery("reminder.list", { workspaceId: workspace.workspaceId });
  const [now, setNow] = useState(() => Date.now());
  const next = nextDue(query.data, now);
  useEffect(() => {
    if (next === null) return;
    // Timers longer than 2^31 ms fire at once.
    const timer = setTimeout(() => setNow(Date.now()), Math.min(next - Date.now(), 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [next]);
  return { ...query, now, ...splitByDue(query.data, now) };
}

function open(app: AppApi, reminder: Reminder) {
  const target = reminder.blockId ? { blockId: reminder.blockId } : {};
  app.open(docPath(reminder.documentId, target), { mode: "replace" });
}

const Item = memo(function Item({ reminder, now }: { reminder: Reminder; now: number }) {
  const app = useApp();
  const ops = useOps();
  const page = useQuery("doc.get", { id: reminder.documentId }).data[0]?.document;
  const at = Date.parse(reminder.at);
  const due = at <= now;
  const title = page?.title || "Untitled";

  const snooze = async (to: Date) => {
    const [doc] = await app.backend.query("doc.get", {
      id: reminder.documentId,
      includeBody: true,
    });
    const edits = snoozeEdits(doc?.body?.markdown ?? "", reminder.ref, to);
    if (edits.length === 0) {
      app.notify({ title: "The page no longer has this reminder", kind: "warning" });
      return;
    }
    await ops.doc.updateBody({ id: reminder.documentId, edits });
  };
  const report = (error: unknown) =>
    app.notify({
      title: "Could not change the reminder",
      description: String(error),
      kind: "error",
    });

  return (
    <li
      className="flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-gray-950/3"
      data-testid="reminder-item"
    >
      <button
        type="button"
        className="min-w-0 grow cursor-pointer text-left"
        onClick={() => open(app, reminder)}
      >
        <div className="truncate text-sm text-gray-900">{reminder.text || title}</div>
        <div className="truncate text-xs text-gray-500">
          <span className={due ? "font-medium text-red-600" : undefined}>
            {new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
            {" · "}
            {fromNow(at, now)}
          </span>
          {reminder.text ? ` · ${title}` : ""}
        </div>
      </button>
      <MenuTrigger>
        <Button size="xs" variant="ghost" aria-label={`Snooze ${reminder.text || title}`}>
          Snooze
        </Button>
        <Menu placement="bottom end">
          {snoozesAt(new Date(now)).map((option) => (
            <MenuItem
              key={option.id}
              onAction={() => void snooze(option.at(new Date())).catch(report)}
            >
              {option.label}
            </MenuItem>
          ))}
        </Menu>
      </MenuTrigger>
      <Button
        size="xs"
        variant="secondary"
        aria-label={`Mark ${reminder.text || title} as done`}
        onPress={() => void ops.reminder.dismiss({ id: reminder.id }).catch(report)}
      >
        Done
      </Button>
    </li>
  );
});

function Section({ title, items, now }: { title: string; items: Reminder[]; now: number }) {
  if (items.length === 0) return null;
  return (
    <section aria-label={title} className="flex flex-col gap-1">
      <h2 className="px-3 text-xs font-medium text-gray-500">{title}</h2>
      <ul>
        {items.map((reminder) => (
          <Item key={reminder.id} reminder={reminder} now={now} />
        ))}
      </ul>
    </section>
  );
}

function canAsk(): boolean {
  return typeof Notification !== "undefined" && Notification.permission === "default";
}

function RemindersView() {
  const { due, upcoming, now, isLoading, error } = useReminders();
  const [ask, setAsk] = useState(canAsk);
  const empty = due.length === 0 && upcoming.length === 0;
  return (
    <div
      className="mx-auto flex min-h-0 w-full max-w-[720px] grow flex-col gap-3 px-6 pt-10"
      data-testid="reminders-view"
    >
      <div className="flex items-center gap-2">
        <h1 className="grow text-lg font-medium text-gray-900">Reminders</h1>
        {ask && (
          <Button
            size="sm"
            variant="secondary"
            onPress={() => void Notification.requestPermission().then(() => setAsk(canAsk()))}
          >
            Turn on notifications
          </Button>
        )}
      </div>
      <div className="flex min-h-0 grow flex-col gap-5 overflow-y-auto pb-8">
        {error ? (
          <ErrorState error={error} />
        ) : isLoading && empty ? (
          <LoadingState />
        ) : empty ? (
          <EmptyState
            title="No reminders"
            icon={<TimeRegular className="size-6" />}
            description="Type @remind in a page, with when: @remind fri 9am, @remind in 2 hours."
          />
        ) : (
          <>
            <Section title="Due" items={due} now={now} />
            <Section title="Upcoming" items={upcoming} now={now} />
          </>
        )}
      </div>
    </div>
  );
}

function RemindersLink() {
  const current = useActiveTab()?.path === PATH;
  const hotkeys = useShortcut("reminders.open");
  const { due } = useReminders();
  const button = (
    <PageLink
      path={PATH}
      aria-current={current ? "page" : undefined}
      className={sidebarItemStyles({ isCurrent: current, className: "mx-2 gap-1.5 px-1.5" })}
    >
      <TimeRegular aria-hidden className="size-4 text-gray-500" />
      <span className="grow">Reminders</span>
      {due.length > 0 && (
        <span
          className="rounded-full bg-red-600 px-1.5 text-[11px] leading-4 font-medium text-white"
          aria-label={`${due.length} due`}
          data-testid="reminders-due-count"
        >
          {due.length}
        </span>
      )}
    </PageLink>
  );
  return hotkeys ? (
    <WithTooltip label="Open reminders" hotkeys={hotkeys} placement="right">
      {button}
    </WithTooltip>
  ) : (
    button
  );
}

function announce(app: AppApi, reminder: Reminder) {
  const title = reminder.text || "Reminder";
  app.notify({
    title,
    kind: "info",
    duration: Infinity,
    action: { label: "Open", onPress: () => open(app, reminder) },
  });
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const shown = new Notification(title, { body: "Reminder from Lydie", tag: reminder.id });
  shown.addEventListener("click", () => {
    window.focus();
    open(app, reminder);
  });
}

// Tells the person when a reminder comes due while the app is open: a toast in the window and,
// where the person allowed them, a system notification. The tag keeps several windows to one.
function Notifier() {
  const app = useApp();
  const { due, isLoading } = useReminders();
  const known = useRef(new Set<string>());
  // What was due before the window opened is in the list, not announced again.
  const started = useRef(false);
  useEffect(() => {
    if (isLoading) return;
    for (const reminder of due) {
      if (known.current.has(reminder.id)) continue;
      known.current.add(reminder.id);
      if (started.current) announce(app, reminder);
    }
    started.current = true;
  }, [app, due, isLoading]);
  return null;
}

export const remindersPlugin = definePlugin({
  id: "reminders",
  name: "Reminders",
  description: "The reminders set with @remind: what is due, what is coming, and a nudge in time.",
  activate(ctx) {
    ctx.views.register({
      path: PATH,
      component: RemindersView,
      title: "Reminders",
      icon: <TimeRegular />,
    });
    ctx.sidebar.register({ id: "reminders", order: 3, component: RemindersLink });
    ctx.layers.register({ id: "reminders.notifier", component: Notifier });
    ctx.commands.register({
      id: "reminders.open",
      title: "Open reminders",
      icon: <TimeRegular />,
      group: "Navigation",
      keybinding: "G R",
      operation: "reminder.list",
      run: ({ app }) => app.open(PATH, { mode: "tab" }),
    });
  },
});

export default remindersPlugin;
