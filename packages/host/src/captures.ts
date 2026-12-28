// What reaches the app from its share extension, and what it tells that and the widgets.
import type { CapturesPorts } from "@lydie/contract/screens";
import type { Blob } from "@lydie/runtime";
import { queries } from "@lydie/store";
import type { Session, SessionState } from "@lydie/sync";

import type { SharedFolder } from "./capture-files.ts";
import { titleOf } from "./capture-item.ts";
import type { CaptureItem } from "./capture-item.ts";
import { createCaptureQueue } from "./capture-queue.ts";
import type { CaptureQueue, CaptureReport, QueueFiles } from "./capture-queue.ts";
import { CaptureHeld, saveHosted, saveLocal } from "./capture-save.ts";
import { shareDestinations, WIDGET_PAGES, widgetPages } from "./capture-widget.ts";
import type { ShareDestinations, WidgetSnapshot } from "./capture-widget.ts";
import type { Core, CoreHost } from "./core-host.ts";
import { createLocalImages } from "./local-images.ts";
import type { ImageFiles } from "./local-images.ts";
import type { LocalWorkspace } from "./local-workspace.ts";

const DESTINATIONS = "destinations.json";
const WIDGET = "widget.json";
const SIGNED_OUT: SessionState = { status: "signed-out" };

export type CapturesOptions = {
  coreHost: Pick<CoreHost, "getSnapshot" | "subscribe">;
  // Null: this build has no hosted workspaces.
  session: Pick<Session, "api" | "user" | "state" | "workspaces"> | null;
  folder: SharedFolder;
  files: QueueFiles;
  // The attachments of the notes on this phone, and those notes opened beside a hosted workspace.
  images: ImageFiles & Blob;
  openLocal(): Promise<LocalWorkspace>;
  onReport(report: CaptureReport): void;
  // The widgets' file has changed.
  reloadWidgets(): void;
};

export type Captures = {
  queue: CaptureQueue;
  // The app came to the foreground.
  foreground(): void;
  // For the screen that lists what waits.
  ports(core: Core): CapturesPorts;
  close(): void;
};

// From here on the queue is emptied when a workspace opens, when the account changes and on `foreground`.
export function createCaptures(options: CapturesOptions): Captures {
  const { coreHost, session, folder, files } = options;
  const queue = createCaptureQueue({ files, save, onReport: options.onReport });
  let core: Core | null = null;
  let offPages = () => {};
  const warn = (what: string) => (error: unknown) => console.warn(what, error);

  async function save(item: CaptureItem): Promise<void> {
    if (item.destination.kind === "hosted") {
      if (!session) throw new CaptureHeld("refused", "This build has no hosted workspaces.");
      return saveHosted(item, files, session);
    }
    const state = coreHost.getSnapshot();
    if (state.kind !== "open") throw new CaptureHeld("waiting", "Lydie is still opening.");
    const blob = options.images;
    if (state.core.images) {
      return saveLocal(item, files, { ...state.core, images: state.core.images, blob });
    }
    // A hosted workspace is open: the notes on this phone are opened beside it for a moment.
    const workspace = await options.openLocal();
    try {
      const images = createLocalImages(workspace, blob);
      await saveLocal(item, files, { ...workspace, images, blob });
    } finally {
      await workspace.store.close();
    }
  }

  async function readShared<T>(name: string): Promise<T | null> {
    try {
      const bytes = await folder.read(name);
      return bytes && (JSON.parse(new TextDecoder().decode(bytes)) as T);
    } catch {
      return null;
    }
  }
  const writeShared = (name: string, value: unknown) =>
    folder.write(name, new TextEncoder().encode(JSON.stringify(value)));

  async function publishDestinations(opened: Core) {
    const account = session?.state.get() ?? SIGNED_OUT;
    const listed =
      account.status === "signed-in" ? await session!.workspaces().catch(() => null) : null;
    const before = await readShared<ShareDestinations>(DESTINATIONS);
    // Someone signed in or out meanwhile, or another workspace opened, which publishes again.
    if (core !== opened || (session && session.state.get() !== account)) return;
    const open = opened.hosted?.workspaceId ?? null;
    await writeShared(DESTINATIONS, shareDestinations(account, listed, before, open));
  }

  // One write at a time: each is made from the file as the one before left it.
  let publishing: Promise<unknown> = Promise.resolve();
  // Undefined `titles` keeps the person's choice.
  function publishPages(shown: Omit<WidgetSnapshot, "titles">, titles?: boolean): Promise<void> {
    const done = publishing.then(async () => {
      const before = await readShared<WidgetSnapshot>(WIDGET);
      const isShown = titles ?? before?.titles ?? true;
      const next: WidgetSnapshot = {
        ...shown,
        titles: isShown,
        pages: isShown ? shown.pages : [],
      };
      if (JSON.stringify(next) === JSON.stringify(before)) return;
      await writeShared(WIDGET, next);
      options.reloadWidgets();
    });
    publishing = done.catch(() => {});
    return done;
  }

  function followPages({ tree, live, workspaceId, hosted }: Core) {
    let offs: (() => void)[] = [];
    let last = "";
    const follow = () => {
      for (const off of offs) off();
      const opened = tree.opened();
      const ids = opened.slice(0, 2 * WIDGET_PAGES).map(({ id }) => id);
      const known = live.get(queries.documentsById(ids));
      const changed = live.get(queries.recent(workspaceId, { limit: 2 * WIDGET_PAGES }));
      const tell = () => {
        const [here, recent] = [known.getSnapshot(), changed.getSnapshot()];
        if (here.isLoading || recent.isLoading) return;
        const pages = widgetPages(opened, here.data, recent.data);
        const said = JSON.stringify(pages);
        if (said === last) return;
        last = said;
        publishPages({ hosted: hosted !== null, pages }).catch(warn("The widgets' pages"));
      };
      offs = [known.subscribe(tell), changed.subscribe(tell)];
      tell();
    };
    let shown = tree.opened();
    const offTree = tree.subscribe(() => {
      if (tree.opened() !== shown) {
        shown = tree.opened();
        follow();
      }
    });
    follow();
    return () => {
      offTree();
      for (const off of offs) off();
    };
  }

  const drain = () => void queue.drain().catch(warn("The share sheet's queue"));
  const arrive = (opened: Core) => {
    drain();
    publishDestinations(opened).catch(warn("The share sheet's places"));
  };
  const follow = () => {
    const state = coreHost.getSnapshot();
    const next = state.kind === "open" ? state.core : null;
    if (next === core) return;
    offPages();
    offPages = () => {};
    core = next;
    if (!core) return;
    arrive(core);
    offPages = followPages(core);
  };
  let status = session?.state.get().status;
  const offs = [
    coreHost.subscribe(follow),
    session?.state.subscribe((next) => {
      if (next.status === status) return;
      status = next.status;
      if (core) arrive(core);
    }),
  ];
  follow();

  return {
    queue,
    foreground() {
      if (core) drain();
    },
    ports: ({ store, tree, workspaceId, hosted }) => ({
      queue: {
        subscribe: queue.subscribe,
        getSnapshot() {
          const { busy, held } = queue.getSnapshot();
          return {
            busy,
            held: held.map(({ id, item, reason }) => ({
              id,
              title: item && titleOf(item),
              place: item?.destination.kind === "hosted" ? item.destination.name : null,
              reason,
            })),
          };
        },
        drain: () => queue.drain(),
        redirect: (id) => queue.redirect(id, { kind: "local" }),
        discard: (id) => queue.discard(id),
      },
      widgetTitles: {
        read: async () => (await readShared<WidgetSnapshot>(WIDGET))?.titles ?? true,
        async write(titles) {
          const opened = tree.opened();
          const ids = opened.slice(0, 2 * WIDGET_PAGES).map(({ id }) => id);
          const [known, changed] = await Promise.all([
            store.query(queries.documentsById(ids)),
            store.query(queries.recent(workspaceId, { limit: 2 * WIDGET_PAGES })),
          ]);
          const pages = widgetPages(opened, known, changed);
          await publishPages({ hosted: hosted !== null, pages }, titles);
        },
      },
    }),
    close() {
      offPages();
      for (const off of offs) off?.();
    },
  };
}
