// The text of each page that is open. Its view is Swift's (Screens/Page/PageText.swift): this asks it by the
// text's number (`native("text.…")`), and it answers until it is told to close, also when its screen is gone.
import type { ThreadAnchor } from "@lydie/contract";
import { createRowMenus, indexCollections, kindIn, UNTITLED } from "@lydie/contract/screens";
import type { MenuRow, RowMenu } from "@lydie/contract/screens";
import { addPhotos, bodyLine, openText, photoName, PHOTOS_ON, photosOf } from "@lydie/host";
import type { Core, Leaving, PhotoSource } from "@lydie/host";
import {
  BLOCK_ACTIONS,
  commentDecorations,
  followPassages,
  insertSections,
  pageThreads,
  threadAccess,
  TURN_INTO,
  whereLinkGoes,
  wikiLinkTo,
} from "@lydie/host/editor";
import type { Typeahead } from "@lydie/host/editor";
import { openLocalText } from "@lydie/host/editor/local-text";
import { toEditorLink } from "@lydie/host/editor/plume-session";
import { cachedPageReads, queries } from "@lydie/store";
import type { AttachedView, Replica, ReplicaAnswer } from "@lydie/sync/pages";

import { host } from "../host.ts";
import type { App } from "./app.ts";
import { files, native } from "./native.ts";

export type TextState = {
  // There is a text to show. Its view is empty until then.
  shown: boolean;
  isLoading: boolean;
  editable: boolean;
  // Said over the text.
  line: string | null;
  canRetry: boolean;
  // It has words that were not sent, to copy from here.
  unsent: boolean;
  // The pages in the page, under its text.
  pages: {
    id: string;
    title: string;
    icon: string | null;
    collection: boolean;
    menu: string | null;
  }[];
  // What those offer, as the lists of the contracts say it (`createRowMenus`).
  menus: RowMenu[];
  takesPhotos: boolean;
  // How many are open.
  comments: number;
  canComment: boolean;
};

type Open = {
  page: string;
  core: Core;
  leaves(how: Leaving): Promise<void>;
  changed?(changes: string): void;
  received?(replica: number, answer: ReplicaAnswer): void;
  failed?(replica: number, message: string): void;
  retry?(): void;
  words?(): string;
  // "Comment" was chosen for this passage; the sheet opens next.
  draft?(quote: ThreadAnchor): void;
  unplaced?(threads: string[]): void;
  edited?(passages: Record<string, ThreadAnchor>): void;
};

const texts = new Map<number, Open>();
let replicas = 0;

const NOTHING: TextState = {
  shown: false,
  isLoading: true,
  editable: false,
  line: null,
  canRetry: false,
  unsent: false,
  pages: [],
  menus: [],
  takesPhotos: false,
  comments: 0,
  canComment: false,
};

function teller(text: number) {
  let last = "";
  return (state: TextState) => {
    const said = JSON.stringify(state);
    if (said !== last) host.emit(`text ${text}`, said);
    last = said;
  };
}

function openLocal(text: number, core: Core, page: string): Open {
  const ask = <T>(what: string, input: object = {}) =>
    native<T>(`text.${what}`, { text, ...input });
  const tell = teller(text);
  const follow = () => {
    const { shown, undrawn, unsaved } = local.state();
    tell({
      ...NOTHING,
      shown,
      isLoading: !shown,
      editable: shown && undrawn === null,
      line: unsaved
        ? `What you wrote last is not saved yet: ${unsaved} It is tried again while Lydie is open.`
        : undrawn &&
          `This page has a block this app cannot show yet (${undrawn}), so you can only read it here.`,
      takesPhotos: PHOTOS_ON && photosOf(core) !== null,
    });
  };
  const local = openLocalText(
    core,
    page,
    {
      load: (json) => ask("load", { json }),
      flush: () => ask("flush"),
      document: () => ask("document"),
      close: () => ask("close"),
    },
    {
      onChange: follow,
      onError: (message) => host.emit(`text ${text} error`, JSON.stringify(message)),
    },
  );
  follow();
  return { page, core, leaves: local.leaves, changed: local.changed };
}

function openHosted(text: number, core: Core, page: string, { passages, setup }: App): Open {
  const { body, leaves } = openText(core.hosted!, page);
  const tell = teller(text);
  const children = core.live.get(queries.children(core.workspaceId, page));
  const databases = core.live.get(queries.databases(core.workspaceId));
  const threads = core.live.get(queries.threads(page));
  const access = core.live.get(queries.myAccess(page));
  const document = core.live.get(queries.getDoc(page, { includeBody: false }));
  const sheet = passages.of(page);
  const rowMenus = createRowMenus(
    {
      hosted: true,
      reads: cachedPageReads(core.store, core.live, core.workspaceId),
      webUrl: setup.webUrl,
    },
    () => follow(),
  );
  let marked = "[]";
  let attached: { view: AttachedView; replica: number } | null = null;
  let isAttaching = false;

  function replicaOf(replica: number): Replica {
    const ask = <T>(call: string, input: object = {}) =>
      native<T>("text.yjs", { text, replica, call, ...input });
    return {
      open: (config) => ask("open", { config }),
      applyUpdates: (updates) => ask("applyUpdates", { updates }),
      applyAwareness: (update) => ask("applyAwareness", { update }),
      tick: () => ask("tick"),
      stateVector: () => ask("stateVector"),
      state: (vector) => ask("state", { vector }),
      close: () => ask("close"),
    };
  }

  function follow() {
    const status = body.status.get();
    const shown = status.kind === "ready" || status.kind === "read-only";
    if (shown && !attached && !isAttaching) {
      // `attach` says what changed before it returns.
      isAttaching = true;
      const replica = ++replicas;
      attached = { replica, view: body.attach(replicaOf(replica)) };
      isAttaching = false;
    } else if (!shown && attached) {
      const { view } = attached;
      attached = null;
      view.detach().catch((error: unknown) => console.warn("Closing the editor", error));
    }
    const comments = pageThreads(threads.getSnapshot().data);
    const decorations = commentDecorations(comments, sheet.getSnapshot().current);
    if (JSON.stringify(decorations) !== marked) {
      marked = JSON.stringify(decorations);
      native("text.comments", { text, decorations }).catch(warn);
    }
    const found = document.getSnapshot().data[0]?.document;
    const level = access.getSnapshot();
    const collections = indexCollections(databases.getSnapshot().data);
    const pages = children.getSnapshot().data.map((child): MenuRow & typeof child => ({
      ...child,
      kind: kindIn(collections, child),
    }));
    const offered = rowMenus.read(pages);
    tell({
      shown,
      isLoading: status.kind === "loading",
      editable: status.kind === "ready",
      line: bodyLine(status),
      canRetry: status.kind === "error",
      unsent: status.kind === "read-only" && "unsent" in status && status.unsent === true,
      pages: pages.map((child) => ({
        id: child.id,
        title: child.title || UNTITLED,
        icon: typeof child.properties.icon === "string" ? child.properties.icon : null,
        collection: child.kind === "collection",
        menu: offered.of(child),
      })),
      menus: offered.menus(),
      takesPhotos: PHOTOS_ON && photosOf(core) !== null,
      comments: comments.open.length,
      canComment:
        !!found &&
        !found.deletedAt &&
        !level.isLoading &&
        threadAccess(level.data[0]?.level).comment,
    });
  }
  rowMenus.follow();
  const offs = [
    () => rowMenus.leave(),
    threads.subscribe(follow),
    access.subscribe(follow),
    document.subscribe(follow),
    sheet.subscribe(follow),
    body.status.subscribe(follow),
    children.subscribe(follow),
    databases.subscribe(follow),
  ];
  follow();

  return {
    page,
    core,
    async leaves(how) {
      if (how === "removed") for (const off of offs.splice(0)) off();
      await leaves(how);
      if (how === "removed") await native("text.close", { text });
    },
    received: (replica, answer) => {
      if (attached?.replica === replica) attached.view.received(answer);
    },
    failed: (replica, message) => {
      console.error("Editor:", message);
      if (attached?.replica === replica) attached.view.failed(message);
    },
    retry: () => body.retry(),
    words: () => body.text(),
    draft: (draft) => sheet.set({ draft }),
    unplaced: (unplaced) => sheet.set({ unplaced }),
    edited(changed) {
      const all = Object.entries(changed).map(([id, anchor]) => ({ id, ...anchor }));
      followPassages(core, pageThreads(threads.getSnapshot().data), all).catch(warn);
    },
  };
}

const warn = (error: unknown) => console.warn("Storing a page's text", error);

export function openPageText(text: number, core: Core, page: string, app: App) {
  try {
    texts.set(text, core.hosted ? openHosted(text, core, page, app) : openLocal(text, core, page));
  } catch (error) {
    teller(text)({ ...NOTHING, isLoading: false, line: "This page's text could not be opened." });
    // Its view is held until it is told to close.
    void native("text.close", { text }).catch(warn);
    throw error;
  }
}

async function leave(text: number, how: Leaving) {
  const open = texts.get(text);
  if (how === "removed") texts.delete(text);
  await open?.leaves(how).catch(warn);
}
// Resolves when what was typed anywhere is stored. "removed": the workspace is about to close.
export const leaveTexts = (how: Leaving) =>
  Promise.all([...texts.keys()].map((text) => leave(text, how))).then(() => {});

const ROWS = 5;
type Row = { id: string; title: string; place: string | null; command: string; args: unknown };

// The pages to offer while `[[query` is being typed.
async function suggest(
  { store, workspaceId }: Core,
  { query }: Typeahead,
  on: string,
): Promise<{ rows: Row[]; hint: string | null }> {
  if (!query.trim()) return { rows: [], hint: "Type to find a page" };
  // Not the page it is typed on.
  const found = await store.search(workspaceId, query, { limit: ROWS + 1 });
  const hits = found.filter(({ id }) => id !== on).slice(0, ROWS);
  const page = async (id: string) =>
    (await store.query(queries.getDoc(id, { includeBody: false })))[0]?.document;
  const rows = await Promise.all(
    hits.map(async ({ id, title }) => {
      // Pages can share a title.
      const parentId = (await page(id))?.parentId;
      const place = parentId ? `In ${(await page(parentId))?.title || UNTITLED}` : "At the top";
      return { id, title, place, ...wikiLinkTo(title) };
    }),
  );
  return { rows, hint: rows.length === 0 ? `No pages match “${query}”` : null };
}

const openAt = (text: number) => {
  const open = texts.get(text);
  if (!open) throw new Error("The page is closed");
  return open;
};

export const textCalls = {
  async leaveText({ text, how }: { text: number; how: Leaving }) {
    await leave(text, how);
  },
  async textChanged({ text, changes }: { text: number; changes: string }) {
    texts.get(text)?.changed?.(changes);
  },
  async textReceived(input: { text: number; replica: number; answer: ReplicaAnswer }) {
    texts.get(input.text)?.received?.(input.replica, input.answer);
  },
  async textFailed({ text, replica, message }: { text: number; replica: number; message: string }) {
    texts.get(text)?.failed?.(replica, message);
  },
  async textDraft({ text, quote }: { text: number; quote: ThreadAnchor }) {
    texts.get(text)?.draft?.(quote);
  },
  async textUnplaced(input: { text: number; threads: string[] }) {
    texts.get(input.text)?.unplaced?.(input.threads);
  },
  async textPassages(input: { text: number; passages: Record<string, ThreadAnchor> }) {
    texts.get(input.text)?.edited?.(input.passages);
  },
  async retryText({ text }: { text: number }) {
    texts.get(text)?.retry?.();
  },
  async textWords({ text }: { text: number }) {
    return openAt(text).words?.() ?? "";
  },
  async suggest({ text, ...typeahead }: { text: number } & Typeahead) {
    const { core, page } = openAt(text);
    return suggest(core, typeahead, page);
  },
  // Where what was tapped in the text leads.
  async followLink(input: { text: number; type: string; attrs: Record<string, unknown> }) {
    const { core, page } = openAt(input.text);
    const link = toEditorLink(input.type, input.attrs);
    return link ? whereLinkGoes(core, page, link) : { kind: "nowhere" };
  },
  // Copies that are ready for a page, which this removes.
  async addPhotos({
    text,
    source,
    picked,
  }: {
    text: number;
    source: PhotoSource;
    picked: { path: string; contentType: string; name: string | null }[];
  }) {
    const { core, page } = openAt(text);
    const store = photosOf(core);
    if (!store) throw new Error("This workspace takes no photos from here");
    const photos = new Map(picked.map((photo) => [photo.path, photo]));
    const { failed, lost, error } = await addPhotos({
      picked: picked.map(({ path, name }) => ({ uri: path, name })),
      documentId: page,
      store,
      async read(photo) {
        const { path, contentType } = photos.get(photo.uri)!;
        const data = await files.read(path);
        await files.remove(path);
        if (!data) throw new Error("This image could not be read");
        const name = photoName(photo, source, new Date());
        return { name, contentType, data: new Uint8Array(data) };
      },
      insert: (targets) => native<boolean>("text.embed", { text, targets }),
    });
    return { failed, lost, error: error instanceof Error ? error.message : null };
  },
  // What the "+" and the block button offer.
  async editorTools() {
    return { insert: insertSections(), turnInto: TURN_INTO, actions: BLOCK_ACTIONS };
  },
};
