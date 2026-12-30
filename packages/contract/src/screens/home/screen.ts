import { newPageInSection, newPageSpace, openInTree } from "../pages/actions.ts";
import type { PagePorts } from "../pages/actions.ts";
import { rowIn, stepMove } from "../pages/arrange.ts";
import { faceOf } from "../pages/kind.ts";
import { createRowMenus, withMenu } from "../pages/menus.ts";
import type { MenuPorts } from "../pages/menus.ts";
import { onlyReads } from "../pages/move-rule.ts";
import { createMover, createQuestions, failed } from "../pages/questions.ts";
import { createAsker } from "../pages/reads.ts";
import { homeNotice } from "../pages/status.ts";
import type { SyncState } from "../pages/status.ts";
import type { TreeItem, TreeRow } from "../pages/tree.ts";
import { createScreen } from "../screen.ts";
import type { LiveEntry, Screen } from "../screen.ts";
import { createUndo } from "../toast.ts";
import type {
  HomeAction,
  HomeEffect,
  HomeEntry,
  HomePage,
  HomeSection,
  HomeState,
} from "./contract.ts";

export type HomeContext = {
  me: string | null;
  // There are workspaces to go to, or an account to sign in to.
  canSwitch: boolean;
  // Null where nobody else is.
  unread: number | null;
  // Null on the notes on this device.
  sync: SyncState | null;
};

export type HomePorts = PagePorts & {
  context: LiveEntry<HomeContext>;
  // Left out where the app draws no menus on rows.
  menus?: MenuPorts;
};
export type HomeScreen = Screen<HomeState, HomeAction, HomeEffect>;

// A connection that drops and is back says nothing.
const SETTLED_MS = 1500;
// The one list of a workspace without sections.
const ALONE = "documents";

const kindOf = (key: string): HomeSection["kind"] =>
  key === "jump" || key === "favorites" ? key : "pages";

const sectionOf = (key: string, more: Partial<HomeSection>): HomeSection => ({
  id: key,
  kind: kindOf(key),
  title: null,
  collapsed: false,
  canAdd: false,
  // The top of someone else's space is not this person's to arrange.
  canArrange: kindOf(key) === "pages" && key !== "shared",
  message: null,
  entries: [],
  ...more,
});

function entryOf(row: TreeRow): HomePage {
  return {
    kind: "page",
    ...faceOf(row.page),
    page: row.kind,
    depth: row.depth,
    expanded: row.expandable ? row.expanded : null,
    menu: null,
  };
}

function sectionsOf(items: readonly TreeItem[], entry: (row: TreeRow) => HomeEntry): HomeSection[] {
  const sections: HomeSection[] = [];
  const last = () => {
    if (sections.length === 0) sections.push(sectionOf(ALONE, {}));
    return sections.at(-1)!;
  };
  for (const item of items) {
    if (item.kind === "section") {
      const { key, title, collapsed, teamspaceId } = item.section;
      sections.push(sectionOf(key, { title, collapsed, canAdd: teamspaceId !== undefined }));
    } else if (item.kind === "empty")
      last().message = item.failed ? "Could not be read" : "No pages yet";
    else if (item.kind === "jump") last().entries = item.rows.map(entry);
    else if (item.kind === "more")
      last().entries.push({ kind: "more", id: item.key, depth: item.depth });
    else last().entries.push(entry(item.row));
  }
  return sections;
}

const rowsOf = (item: TreeItem): readonly TreeRow[] =>
  item.kind === "page" ? [item.row] : item.kind === "jump" ? item.rows : [];

export function homeScreen(ports: HomePorts): HomeScreen {
  const { tree, context, hosted, reads, wait } = ports;
  // Before the first State, or the pages would show as one list first.
  const { me: first } = context.getSnapshot();
  if (first !== null) tree.signedInAs(first);
  return createScreen<HomeState, HomeAction, HomeEffect>(({ send, changed }) => {
    const asker = createAsker(reads, changed);
    const questions = createQuestions(send);
    const undo = createUndo(ports.writer, send);
    const move = createMover(ports, send, questions, undo);
    // The tree keeps the row of a page while nothing about it changed.
    const entries = new WeakMap<TreeRow, HomePage>();
    const entry = (row: TreeRow) => {
      let known = entries.get(row);
      if (!known) entries.set(row, (known = entryOf(row)));
      return known;
    };

    const menus = createRowMenus(ports.menus, changed);
    const dressed = withMenu<HomePage>();

    let notice: string | null = null;
    let coming: string | null = null;
    let cancel = () => {};
    const follow = () => {
      const { me, sync } = context.getSnapshot();
      if (me !== null) tree.signedInAs(me);
      const next = sync ? homeNotice(sync) : null;
      if (next !== coming) {
        coming = next;
        cancel();
        cancel = wait(SETTLED_MS, () => {
          notice = next;
          changed();
        });
      }
      changed();
    };

    // Sections of a workspace that is still on its way, or cannot be read, would all say they are empty.
    const isBare = () => {
      const { rows, error } = tree.getSnapshot();
      const isSyncing = context.getSnapshot().sync?.awaitingFirstSync ?? false;
      return rows.length === 0 && (isSyncing || error !== undefined);
    };

    // A second tap while the first page is being made would make two.
    let making = false;
    const newPage = (section: string | null) => {
      const { items } = tree.getSnapshot();
      const found = items.find((item) => item.kind === "section" && item.section.key === section);
      const teamspaceId =
        section === null
          ? newPageSpace(items)
          : found?.kind === "section"
            ? found.section.teamspaceId
            : undefined;
      if (making || teamspaceId === undefined || (section !== null && isBare())) return;
      making = true;
      send({ type: "haptic", style: "selection" });
      newPageInSection(ports, teamspaceId)
        .then(
          (page) => send({ type: "openPage", page, isNew: true }),
          failed(send, "Could not make a page"),
        )
        .finally(() => {
          making = false;
        });
    };

    const shows = (id: string) =>
      tree
        .getSnapshot()
        .items.some((item) =>
          item.kind === "jump"
            ? item.rows.some((row) => row.id === id)
            : item.kind === "page" && item.row.id === id,
        );

    // Someone who may only read a page does not say where it goes.
    const fails = failed(send, "Could not move the page");
    const mayMove = async (id: string) =>
      !hosted || !onlyReads((await reads.once("access", { id }))[0]?.level);

    const drop = ({ page, section, parent, before, after }: Dropped) => {
      const { items } = tree.getSnapshot();
      const from = rowIn(items, page);
      const into = parent ? rowIn(items, parent) : null;
      if (!from || (parent && !into)) return;
      const parentId = parent ?? null;
      const target = tree
        .getSnapshot()
        .items.find((item) => item.kind === "section" && item.section.key === section);
      const isOther = parentId === null && section !== (from.section || ALONE);
      const teamspaceId =
        isOther && target?.kind === "section" ? target.section.teamspaceId : undefined;
      move(
        page,
        {
          parentId,
          ...(before ? { beforeId: before } : {}),
          ...(after ? { afterId: after } : {}),
          ...(teamspaceId === undefined ? {} : { teamspaceId }),
        },
        // To see it where it went.
        { onMoved: () => openInTree(tree, parentId) },
      );
    };

    return {
      state() {
        const { items, isLoading, error } = tree.getSnapshot();
        const { canSwitch, unread, sync } = context.getSnapshot();
        const isSyncing = sync?.awaitingFirstSync ?? false;
        const drawn = isBare() ? [] : items;
        const offered = menus.read(drawn.flatMap(rowsOf));
        const sections = sectionsOf(drawn, (row) => dressed(entry(row), offered.of(row)));
        const bare = sections.length === 0;
        const phase = isLoading
          ? "loading"
          : !bare
            ? "ready"
            : error
              ? "failed"
              : isSyncing
                ? "syncing"
                : "empty";
        const messages = {
          loading: null,
          ready: null,
          failed: `Your pages could not be read. ${error?.message}`,
          syncing: "Getting your pages",
          empty: "No pages yet. Make the first one with the button below.",
        };
        const workspace = hosted ? asker.ask("workspace", {}).data[0] : undefined;
        return {
          phase,
          message: messages[phase],
          title: hosted ? (workspace?.name ?? "Lydie Cloud") : "Notes",
          notice:
            error && !bare
              ? {
                  text: `Some of your pages could not be read. ${error.message}`,
                  pressable: false,
                }
              : notice
                ? { text: notice, pressable: true }
                : null,
          inbox:
            unread === null
              ? null
              : { unread, badge: unread > 99 ? "99+" : unread > 0 ? String(unread) : null },
          canSwitch,
          sections,
          menus: offered.menus(),
        };
      },
      dispatch(action) {
        switch (action.type) {
          case "toggleSection": {
            const { items } = tree.getSnapshot();
            if (
              !isBare() &&
              items.some((item) => item.kind === "section" && item.section.key === action.section)
            )
              tree.toggleSection(action.section);
            return;
          }
          case "togglePage":
            if (rowIn(tree.getSnapshot().items, action.page)?.row.expandable)
              tree.toggle(action.page);
            return;
          case "showMore": {
            const more = tree.getSnapshot().items.find((item) => item.key === action.entry);
            if (more?.kind === "more") tree.showMore(more.level);
            return;
          }
          case "pressPage":
            if (shows(action.page)) send({ type: "preparePage", page: action.page });
            return;
          case "openPage":
            if (shows(action.page)) send({ type: "openPage", page: action.page, isNew: false });
            return;
          case "newPage":
            newPage(action.section ?? null);
            return;
          case "dropPage":
            if (isBare()) return;
            mayMove(action.page).then((may) => may && drop(action), fails);
            return;
          case "stepPage": {
            if (isBare()) return;
            const to = stepMove(tree.getSnapshot().items, action.page, action.by === "up" ? -1 : 1);
            if (to) mayMove(action.page).then((may) => may && move(action.page, to), fails);
            return;
          }
          case "undoStep":
            undo.take(action.step);
            return;
          case "answer":
            questions.answer(action.ask, action.yes);
            return;
          // What is wrong with sync is said, and put right, with the account.
          case "openNotice":
            if (notice) send({ type: "openWorkspaces" });
            return;
          case "openInbox":
            if (context.getSnapshot().unread !== null) send({ type: action.type });
            return;
          case "openWorkspaces":
            if (context.getSnapshot().canSwitch) send({ type: action.type });
            return;
          case "openTrash":
            send({ type: action.type });
        }
      },
      connect() {
        asker.follow();
        menus.follow();
        const offs = [tree.subscribe(changed), context.subscribe(follow)];
        follow();
        return () => {
          for (const off of offs) off();
          cancel();
          // Asked again by whoever comes back.
          coming = notice;
          asker.leave();
          menus.leave();
        };
      },
    };
  });
}

type Dropped = Extract<HomeAction, { type: "dropPage" }>;
