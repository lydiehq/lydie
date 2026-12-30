import { definePlugin, PageLink, useActiveTab, useShortcut } from "@lydie/plugin-api";
import { askFirst, showToast, trashScreen, unhandled, useScreen } from "@lydie/plugin-api/screens";
import type { ScreenDef, TrashAction, TrashEffect, TrashState } from "@lydie/plugin-api/screens";
import {
  Button,
  Delete2Regular,
  EmptyState,
  ErrorState,
  LoadingState,
  sidebarItemStyles,
  TrashIllustration,
  WithTooltip,
} from "@lydie/plugin-api/ui";

const trash: ScreenDef<null, TrashState, TrashAction, TrashEffect> = {
  open: (_, { backend, ...ports }) =>
    trashScreen({
      ...ports,
      dayText: (timestamp) => new Date(timestamp).toLocaleString(),
      live: backend.live("trash.list", { workspaceId: ports.workspaceId }),
    }),
  perform(effect, { app, dispatch }) {
    switch (effect.type) {
      case "openPage":
        return app.openDoc(effect.page, { mode: "tab" });
      case "confirm":
        return askFirst(app, effect, dispatch);
      case "toast":
        return showToast(app, effect);
      default:
        return unhandled(effect);
    }
  },
};

type ItemProps = {
  entry: TrashState["entries"][number];
  busy: boolean;
  dispatch: (action: TrashAction) => void;
};

function Item({ entry, busy, dispatch }: ItemProps) {
  return (
    <li
      className="flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-gray-950/3"
      data-testid="trash-item"
    >
      <div className="min-w-0 grow">
        <div className="truncate text-sm text-gray-900">{entry.title}</div>
        <div className="text-xs text-gray-500">{entry.detail}</div>
      </div>
      {entry.canRestore && (
        <Button
          size="xs"
          variant="secondary"
          isDisabled={busy}
          onPress={() => dispatch({ type: "restore", entry: entry.id })}
        >
          Restore
        </Button>
      )}
      {entry.canDelete && (
        <Button
          size="xs"
          variant="ghost"
          aria-label={`Delete ${entry.title} forever`}
          isDisabled={busy}
          onPress={() => dispatch({ type: "delete", entry: entry.id })}
        >
          Delete forever
        </Button>
      )}
    </li>
  );
}

function TrashView() {
  const [state, dispatch] = useScreen(trash, null);
  const { phase, message, detail, retry, busy, canEmpty, entries } = state;
  return (
    <div
      className="mx-auto flex min-h-0 w-full max-w-[720px] grow flex-col gap-3 px-6 pt-10"
      data-testid="trash-view"
    >
      <div className="flex items-center gap-2">
        <h1 className="grow text-lg font-medium text-gray-900">Trash</h1>
        {canEmpty && (
          <Button
            size="sm"
            variant="secondary"
            isDisabled={busy}
            onPress={() => dispatch({ type: "empty" })}
          >
            Empty trash
          </Button>
        )}
      </div>
      {phase === "ready" && detail && <p className="text-sm text-gray-500">{detail}</p>}
      <div className="min-h-0 grow overflow-y-auto pb-8">
        {phase === "failed" ? (
          <ErrorState
            error={message}
            action={
              retry && (
                <Button size="sm" variant="secondary" onPress={() => dispatch({ type: "refresh" })}>
                  {retry}
                </Button>
              )
            }
          />
        ) : phase === "loading" ? (
          <LoadingState />
        ) : phase === "empty" ? (
          <EmptyState
            title={message ?? ""}
            illustration={<TrashIllustration />}
            description={detail}
          />
        ) : (
          <ul aria-label="Deleted items">
            {entries.map((entry) => (
              <Item key={entry.id} entry={entry} busy={busy} dispatch={dispatch} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// The sidebar's "Trash" entry, laid out as Home's (`HomeLink`): current while the trash is open.
function TrashLink() {
  const current = useActiveTab()?.path === "/trash";
  const hotkeys = useShortcut("trash.open");
  const button = (
    <PageLink
      path={"/trash"}
      aria-current={current ? "page" : undefined}
      className={sidebarItemStyles({ isCurrent: current, className: "mx-2 gap-1.5 px-1.5" })}
    >
      <Delete2Regular aria-hidden className="size-4 text-gray-500" />
      Trash
    </PageLink>
  );
  return hotkeys ? (
    <WithTooltip label="Open trash" hotkeys={hotkeys} placement="right">
      {button}
    </WithTooltip>
  ) : (
    button
  );
}

export const trashPlugin = definePlugin({
  id: "trash",
  name: "Trash",
  description: "Restore or permanently delete trashed documents.",
  activate(ctx) {
    ctx.views.register({
      path: "/trash",
      component: TrashView,
      title: "Trash",
      icon: <Delete2Regular />,
      screen: { contract: "trash", def: trash },
    });
    ctx.sidebar.register({ id: "trash", order: 900, component: TrashLink });
    ctx.commands.register({
      id: "trash.open",
      title: "Open trash",
      icon: <Delete2Regular />,
      group: "Navigation",
      keybinding: "G T",
      operation: "trash.list",
      run: ({ app }) => app.open("/trash", { mode: "tab" }),
    });
  },
});

export default trashPlugin;
