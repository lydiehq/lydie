import {
  ContributionBoundary,
  matchesPath,
  PageLink,
  useActiveTab,
  useContributions,
  useDeviceSetting,
  useShortcut,
  useStatus,
} from "@lydie/plugin-api";
import type { Contributed } from "@lydie/plugin-api";
import {
  AddRegular,
  AdminBadge,
  Button,
  DownRegular,
  FileNewRegular,
  KeyCaps,
  Menu,
  MenuItem,
  MenuTrigger,
  Search2Regular,
  sidebarItemStyles,
  SidebarNotice,
  sidebarSectionTitleClass,
  StatusBanner,
  SyncIndicator,
} from "@lydie/ui";
import type { ReactNode } from "react";

import { useHostInternal } from "./context.ts";
import { dragStyle, TOP_ROW_HEIGHT, topRowPad, useTitleBarInset } from "./title-bar.ts";
import { WorkspaceMenu } from "./WorkspaceMenu.tsx";

// A row that runs a command, laid out as the plugins' own rows (Home, Trash), with the command's
// shortcut at its end (Search shows ⌘K).
function ActionRow({
  label,
  icon,
  hotkeys,
  onPress,
  hideKeysOnHover,
}: {
  label: string;
  icon: ReactNode;
  hotkeys: ReturnType<typeof useShortcut>;
  onPress: () => void;
  hideKeysOnHover?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onPress}
      className={sidebarItemStyles({ className: "mx-2 gap-1.5 px-1.5" })}
    >
      {icon}
      <span className="min-w-0 grow truncate text-left">{label}</span>
      {/* No keyboard to press them on a touch screen. */}
      {hotkeys && (
        <KeyCaps
          hotkeys={hotkeys}
          className={`shrink-0 pr-0.5 text-xs font-normal pointer-coarse:hidden ${hideKeysOnHover ? "group-hover/new:invisible group-has-[[data-new-menu]:focus-visible]/new:invisible group-has-[[aria-expanded=true]]/new:invisible" : ""}`}
        />
      )}
    </button>
  );
}

function NavigationRow({ entry, admin }: { entry: Contributed<"navigation">; admin: boolean }) {
  const tab = useActiveTab();
  const current = tab !== null && matchesPath(entry.path, tab.opening ?? tab.path);
  return (
    <PageLink
      path={entry.path}
      aria-current={current ? "page" : undefined}
      className={sidebarItemStyles({ isCurrent: current, className: "mx-2 gap-1.5 px-1.5" })}
    >
      <span aria-hidden className="flex size-4 shrink-0 text-gray-500 [&_svg]:size-4">
        {entry.icon}
      </span>
      <span className="min-w-0 truncate">{entry.title}</span>
      {admin && <AdminBadge />}
      {entry.badge && (
        <span className="ml-auto shrink-0 pr-0.5 text-xs font-normal text-gray-500 tabular-nums empty:hidden">
          <ContributionBoundary pluginId={entry.pluginId} label="Navigation badge" fallback={null}>
            <entry.badge />
          </ContributionBoundary>
        </span>
      )}
    </PageLink>
  );
}

// "New document", and at its end (on hover, in the shortcut's place) a menu of what else can be
// made: the commands with `newMenu`. Without any, the row alone.
function NewRow() {
  const host = useHostInternal();
  const newKeys = useShortcut("core.newDocument");
  const commands = useContributions("command").filter(
    (c) => c.newMenu && (!c.when || c.when(host.app)),
  );
  const row = (
    <ActionRow
      label="New document"
      icon={<AddRegular aria-hidden className="size-4 shrink-0 text-gray-500" />}
      hotkeys={newKeys}
      onPress={() => void host.app.runCommand("core.newDocument")}
      hideKeysOnHover={commands.length > 0}
    />
  );
  if (commands.length === 0) return row;
  return (
    <div className="group/new relative flex flex-col">
      {row}
      <MenuTrigger>
        <Button
          variant="ghost"
          size="icon-xs"
          data-new-menu
          aria-label="New collection…"
          tooltip="New collection…"
          tooltipOptions={{ placement: "top", offset: 8 }}
          className="absolute top-1/2 right-3.5 -translate-y-1/2 text-gray-500 opacity-0 group-hover/new:opacity-100 hover:text-gray-700 focus-visible:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100"
        >
          <DownRegular aria-hidden className="size-3.5" />
        </Button>
        <Menu placement="bottom end" onAction={(id) => void host.app.runCommand(String(id))}>
          <MenuItem id="core.newDocument" icon={<FileNewRegular />}>
            Document
          </MenuItem>
          {commands.map((c) => (
            <MenuItem key={c.id} id={c.id} icon={c.icon}>
              {c.newMenu}
            </MenuItem>
          ))}
        </Menu>
      </MenuTrigger>
    </div>
  );
}

// Shown until dismissed, once per device.
function BetaNotice() {
  const [dismissed, setDismissed] = useDeviceSetting("shell.betaNoticeDismissed", false);
  if (dismissed) return null;
  return (
    <div className="mb-2 flex shrink-0 flex-col">
      <SidebarNotice
        title="Lydie is in beta"
        onDismiss={() => setDismissed(true)}
        testId="beta-notice"
      >
        It is under active development, so expect rough edges and frequent changes.
      </SidebarNotice>
    </div>
  );
}

// Sections that are each a single row (Trash, Playground) stand together without the gap
// between sections, as Home does with Search and New document.
function groupRows<T extends { title?: string; fill?: boolean }>(sections: T[]): T[][] {
  const groups: T[][] = [];
  for (const section of sections) {
    const row = !section.title && !section.fill;
    const last = groups.at(-1);
    if (row && last && !last[0]!.title && !last[0]!.fill) last.push(section);
    else groups.push([section]);
  }
  return groups;
}

export function Sidebar() {
  const host = useHostInternal();
  const inset = useTitleBarInset(host.platform);
  const contributed = useContributions("sidebar");
  const replaced = new Set(contributed.flatMap((s) => s.replaces ?? []));
  const sections = contributed.filter((s) => !replaced.has(s.id));
  const navigation = useContributions("navigation");
  const adminOnly = new Set(
    host.app.plugins
      ?.list()
      .filter((p) => p.adminOnly)
      .map((p) => p.id),
  );
  const statusItems = useContributions("statusBar");
  const status = useStatus();
  // Search opens the command palette, which finds documents by title and content as well as
  // commands.
  const searchKeys = useShortcut("core.palette");
  // Search and New document are rows of their own. They follow a leading section that is
  // itself a row (Home) and the navigation entries, as one group; without any they lead the column.
  const lead = sections[0] && !sections[0].title && !sections[0].fill ? sections[0] : null;
  const actions = (
    <div className="flex shrink-0 flex-col">
      <ActionRow
        label="Search"
        icon={<Search2Regular aria-hidden className="size-4 shrink-0 text-gray-500" />}
        hotkeys={searchKeys}
        onPress={() => void host.app.runCommand("core.palette")}
      />
      <NewRow />
    </div>
  );
  const renderStatus = (item: (typeof statusItems)[number]) => (
    <ContributionBoundary
      key={`${item.pluginId}:${item.id}`}
      pluginId={item.pluginId}
      label="Status"
      compact
    >
      <item.component />
    </ContributionBoundary>
  );
  const renderSection = (section: (typeof sections)[number]) => (
    <section
      key={`${section.pluginId}:${section.id}`}
      aria-label={section.title ?? section.id}
      // A section whose component renders nothing (no favorites yet) takes no room in the
      // column, title and all.
      className={`group/section has-[>[data-section-body]:empty]:hidden ${section.fill ? "flex min-h-0 flex-1 flex-col" : "flex shrink-0 flex-col"}`}
    >
      {section.title && (
        <div className="flex items-center gap-px pr-3 pb-1 pl-4">
          <h2 className={`grow ${sidebarSectionTitleClass}`}>
            {section.title}
            {adminOnly.has(section.pluginId) && <AdminBadge className="ml-1.5" />}
          </h2>
          {/* The tree rows' hover actions, at the same size. */}
          {section.actions?.map((action) => (
            <Button
              key={action.label}
              variant="ghost"
              size="icon-xs"
              aria-label={action.label}
              tooltipOptions={{ placement: "top", offset: 8 }}
              onPress={() => void action.run(host.app)}
              className="-my-0.5 text-gray-500 opacity-0 group-hover/section:opacity-100 hover:text-gray-700 focus-visible:opacity-100"
            >
              {action.icon}
            </Button>
          ))}
        </div>
      )}
      <div data-section-body className="contents">
        <ContributionBoundary pluginId={section.pluginId} label="Sidebar" compact>
          <section.component />
        </ContributionBoundary>
      </div>
    </section>
  );

  return (
    <nav aria-label="Sidebar" className="flex h-full min-h-0 flex-col" data-testid="sidebar">
      {/* As in Linear: a drawn title bar gets a row of its own for the window buttons; without
          one (web, native frame) or without the buttons (full screen) the workspace row is level
          with the tab row. The sidebar's toggle starts the tab row (`TabBar` in LayoutView.tsx),
          open or collapsed. Peeking, the sidebar starts below the tab row, which holds the window
          buttons. */}
      {inset.custom && (
        <div
          className="shrink-0 [[data-peek]_&]:hidden"
          style={{
            ...dragStyle,
            height: (inset.left || inset.right ? TOP_ROW_HEIGHT : 0) + topRowPad(inset),
          }}
        />
      )}
      <div className="flex h-10 shrink-0 items-center gap-1 px-2">
        <WorkspaceMenu />
      </div>
      {status.rejected && status.rejected.length > 0 && (
        <StatusBanner
          kind="error"
          variant="card"
          className="mx-2"
          action={
            host.backend.status.dismissRejected && (
              <Button
                variant="ghost"
                size="xs"
                onPress={() => host.backend.status.dismissRejected?.()}
              >
                Dismiss
              </Button>
            )
          }
        >
          {status.rejected.length} change{status.rejected.length === 1 ? " was" : "s were"} refused
          by the server: {status.rejected[0]!.reason.message}
        </StatusBanner>
      )}
      {!host.backend.info.persistent && !host.backend.info.ephemeral && (
        <StatusBanner kind="warning" variant="card" className="mx-2">
          This browser is not keeping your notes: they are lost when the tab closes.
        </StatusBanner>
      )}
      <div className="flex min-h-0 grow flex-col gap-3 overflow-hidden py-2">
        <div className="flex shrink-0 flex-col">
          {lead && renderSection(lead)}
          {navigation.map((entry) => (
            <NavigationRow key={entry.id} entry={entry} admin={adminOnly.has(entry.pluginId)} />
          ))}
          {actions}
        </div>
        {groupRows(sections.filter((section) => section !== lead)).map((group) =>
          group.length === 1 ? (
            renderSection(group[0]!)
          ) : (
            <div key={`${group[0]!.pluginId}:${group[0]!.id}`} className="flex shrink-0 flex-col">
              {group.map(renderSection)}
            </div>
          ),
        )}
      </div>
      <BetaNotice />
      <div className="flex shrink-0 flex-col gap-1 px-3 py-2">
        {/* One row of icons, lined up with the sidebar's own (the sync state is an icon too, its
            label in a tooltip). Wraps rather than squeezing: on a narrow sidebar the right-hand
            status items take a line of their own, still on the right. */}
        <div className="flex flex-wrap items-center gap-x-1 gap-y-1">
          {statusItems.filter((item) => item.align === "left").map(renderStatus)}
          {!statusItems.some((item) => item.replacesSyncIndicator) && (
            <SyncIndicator
              compact
              state={status.sync}
              pending={status.pendingOperations + status.pendingUploads}
              conflicts={status.conflicts}
              rejected={status.rejected?.length ?? 0}
            />
          )}
          <div className="ml-auto flex items-center gap-2">
            {statusItems.filter((item) => item.align !== "left").map(renderStatus)}
          </div>
        </div>
      </div>
    </nav>
  );
}
