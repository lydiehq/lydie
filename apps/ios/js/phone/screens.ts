// Every screen of the contracts over what is open here, by its name: who looks, on which day, and what they may
// do, kept current while a screen is open.
import {
  capturesScreen,
  collectionViewsScreen,
  commentsScreen,
  deleteAccountScreen,
  editPropertyScreen,
  homeScreen,
  inboxScreen,
  moveCardScreen,
  movePageScreen,
  onlyReads,
  pageHeadScreen,
  pageMenuScreen,
  pagePropertiesScreen,
  rowActionsScreen,
  searchScreen,
  signInScreen,
  trashScreen,
  viewChoices,
  viewOptionsScreen,
  workspacesScreen,
} from "@lydie/contract/screens";
import type {
  AccountConfirmation,
  CommentsOpen,
  EditPropertyOpen,
  LiveEntry,
  MoveCardOpen,
  Screen,
  SyncState,
  ViewOptionsOpen,
} from "@lydie/contract/screens";
import {
  clock,
  confirmationFor,
  deleteAccount,
  deletionFailure,
  msLeftToday,
  openCollection,
  pagePorts,
  searchPorts,
  settable,
  signInFailure,
  UnsentChangesError,
} from "@lydie/host";
import type { Core, Proof } from "@lydie/host";
import { localToday, pageReads, queries } from "@lydie/store";
import type { SyncStatus } from "@lydie/sync";

import { LOCAL } from "./app.ts";
import type { App } from "./app.ts";

export type AnyScreen = Screen<unknown, never, unknown>;
type Source = { subscribe(listener: () => void): () => void } | null | undefined;

const ON_THIS_PHONE = "local";

// The day changes under an open screen too.
const day = (() => {
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const tick = () => {
    timer = listeners.size > 0 ? setTimeout(tick, msLeftToday(new Date())) : null;
    for (const listener of [...listeners]) listener();
  };
  return {
    get: localToday,
    subscribe(listener: () => void) {
      listeners.add(listener);
      timer ??= setTimeout(tick, msLeftToday(new Date()));
      return () => void listeners.delete(listener);
    },
    // Timers stand still while the app is suspended.
    check: () => {
      if (timer) clearTimeout(timer);
      tick();
    },
  };
})();
export const checkDay = day.check;

// Without what changes with every byte sent.
function syncOf(status: SyncStatus | null | undefined): SyncState | null {
  if (!status) return null;
  const { state, reason, pendingOperations, rejected, outdated, awaitingFirstSync } = status;
  return { state, reason, pendingOperations, rejected, outdated, awaitingFirstSync };
}

export function openScreen(app: App, core: Core, name: string, open: unknown) {
  const { store, runtime, live, hosted, workspaceId } = core;
  const { cloud } = app;
  const offs: (() => void)[] = [];
  const page = open as string;

  // A value of several sources, worked out again when one of them says it changed.
  function following<T>(sources: Source[], read: () => T): LiveEntry<T> {
    const value = settable(read());
    for (const source of sources) if (source) offs.push(source.subscribe(() => value.set(read())));
    return value;
  }

  const account = () => cloud?.session.state.get() ?? { status: "signed-out" as const };
  const session = cloud?.session.state;
  const signedIn = () => {
    const now = account();
    return now.status === "signed-out" ? null : now.user.id;
  };
  const members = live.get(queries.workspaceMembers(workspaceId));
  const names = () =>
    hosted
      ? new Map(
          members
            .getSnapshot()
            .data.map((m) => [m.userId, m.userName ?? m.userEmail ?? m.userId] as const),
        )
      : new Map([[ON_THIS_PHONE, "Me"]]);
  const me = () => (hosted ? signedIn() : null);

  const ports = pagePorts(core, () => ({ me: me(), api: cloud?.session.api ?? null }));
  const webUrl = hosted ? app.setup.webUrl : null;
  const menus = { hosted: ports.hosted, reads: ports.reads, webUrl };
  const looks = (level: () => boolean) =>
    following([session, members, day, ...levels], () => ({
      me: me() ?? ON_THIS_PHONE,
      today: day.get(),
      names: names(),
      canEdit: level(),
      hosted: hosted !== null,
    }));
  const levels: Source[] = [];
  // Whether this person may change a collection.
  const mayEdit = (id: string) => {
    const access = live.get(queries.myAccess(id));
    levels.push(access);
    return () => !hosted || !onlyReads(access.getSnapshot().data[0]?.level);
  };
  const values = () => ({ ...ports, views: live, context: looks(() => true) });
  const sheet = (collection: string) => ({
    definition: live.definition,
    views: live,
    context: looks(mayEdit(collection)),
    choices: viewChoices(store),
    writer: runtime,
    reads: pageReads(store, workspaceId),
  });
  const outdated = following(
    [cloud?.session.outdated],
    () => cloud?.session.outdated.get() ?? false,
  );

  // Whoever was here before leaves the phone when it is another account.
  async function enter(attempt: () => Promise<unknown>): Promise<boolean> {
    const before = cloud!.session.user()?.id ?? null;
    if (!(await attempt())) return false;
    await app.accountChanged(before);
    return true;
  }

  async function confirmAs(
    userId: string,
    confirmation: AccountConfirmation,
    password: string | null,
  ): Promise<Proof | null> {
    const again = { sameUserAs: userId };
    if (confirmation === "password") return { password: password ?? "" };
    if (confirmation === "google") return (await app.googleSignIn(again)) ? {} : null;
    if (confirmation === null) return {};
    const signed = await app.appleSignIn(again);
    if (!signed) return null;
    return signed.authorizationCode ? { appleAuthorizationCode: signed.authorizationCode } : {};
  }

  function make(): AnyScreen {
    switch (name) {
      case "home":
        return homeScreen({
          ...ports,
          menus,
          context: following([session, hosted?.status, hosted?.inbox], () => ({
            me: me(),
            canSwitch: cloud !== null,
            unread: hosted ? hosted.inbox.get().unread : null,
            sync: syncOf(hosted?.status.get()),
          })),
        });
      case "search":
        return searchScreen(
          { ...ports, ...searchPorts(core), menus, prefetch: (ids) => hosted?.prefetch(ids) },
          (open as string | null) ?? "",
        );
      case "trash":
        return trashScreen({
          ...ports,
          dayText: (timestamp) =>
            new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
        });
      case "pageMenu":
        return pageMenuScreen(page, { ...ports, webUrl });
      case "rowActions":
        return rowActionsScreen({ ...ports, webUrl });
      case "movePage":
        return movePageScreen(page, { ...ports, ...searchPorts(core) });
      case "pageHead":
        return pageHeadScreen(page, values());
      case "pageProperties":
        return pagePropertiesScreen(page, values());
      case "editProperty":
        return editPropertyScreen(open as EditPropertyOpen, values());
      case "collection":
        return openCollection(core, page, looks(mayEdit(page)), menus);
      case "collectionViews":
        return collectionViewsScreen(page, sheet(page));
      case "viewOptions": {
        const asked = open as ViewOptionsOpen;
        return viewOptionsScreen(asked, sheet(asked.collection));
      }
      case "moveCard": {
        const asked = open as MoveCardOpen;
        return moveCardScreen(asked, sheet(asked.collection));
      }
      case "inbox":
        return inboxScreen({
          ...clock,
          inbox: hosted?.inbox ?? null,
          context: following([session, members, app.push?.state], () => {
            const push = app.push?.state.get();
            return {
              me: signedIn(),
              names: names(),
              notifications: push === "off" || push === "denied" ? push : null,
            };
          }),
        });
      case "comments": {
        const asked = open as CommentsOpen;
        return commentsScreen(asked, {
          ...ports,
          ...clock,
          context: following([session, members], () => ({ me: signedIn(), names: names() })),
          view: app.passages.of(asked.page),
        });
      }
      case "workspaces":
        return workspacesScreen({
          context: following(
            [
              session,
              hosted?.status,
              hosted?.rejected,
              cloud?.session.outdated,
              app.captures.queue,
              app.syncLog.lines,
            ],
            () => {
              const now = account();
              return {
                account:
                  now.status === "signed-out"
                    ? null
                    : { status: now.status, id: now.user.id, email: now.user.email },
                open: hosted?.workspaceId ?? null,
                sync: syncOf(hosted?.status.get()),
                outdated: outdated.getSnapshot(),
                refused: (hosted?.rejected.get() ?? []).map((change) => change.reason.message),
                waiting: app.captures.queue.getSnapshot().held.length,
                diagnostics: app.syncLog.lines.get(),
              };
            },
          ),
          list: async () => (await cloud?.session.workspaces()) ?? [],
          open: (id) =>
            app.openWorkspace(id === null ? LOCAL : { kind: "hosted", workspaceId: id }),
          signOut: (options) =>
            app.signOutHere(options).then(
              () => true,
              (error: unknown) => {
                if (error instanceof UnsentChangesError) return false;
                throw error;
              },
            ),
          dismissRefused: () => hosted?.dismissRejected(),
          kept: hosted && {
            read: () => hosted.keptTexts(),
            subscribe: (listener) => hosted.onKept(listener),
            discard: (documentId) => hosted.discardText(documentId),
          },
          report: (what, error) => console.error(`${what} failed`, error),
        });
      case "signIn":
        return signInScreen({
          outdated,
          email: cloud!.session.user()?.email ?? "",
          providers: ["apple", "google"],
          provider: (provider) =>
            enter(() => (provider === "apple" ? app.appleSignIn() : app.googleSignIn())),
          signIn: (input) => enter(() => cloud!.session.signIn(input)),
          verify: (input) => enter(() => cloud!.session.verifySignIn(input)),
          failure: signInFailure,
        });
      case "deleteAccount":
        return deleteAccountScreen({
          context: following([session, cloud?.session.outdated], () => {
            const now = account();
            return {
              account:
                now.status === "signed-in"
                  ? { email: now.user.email, twoFactor: now.user.twoFactorEnabled === true }
                  : null,
              outdated: outdated.getSnapshot(),
            };
          }),
          confirmation: async () => confirmationFor(await cloud!.session.signInMethods(), true),
          async deleteAccount({ confirmation, password, code }) {
            const userId = cloud!.session.user()?.id;
            if (!userId) return false;
            return deleteAccount({
              session: cloud!.session,
              kv: cloud!.kv,
              confirm: () => confirmAs(userId, confirmation, password),
              ...(code ? { code } : {}),
              async leave(id) {
                await app.accountChanged(id);
                await app.signOutHere();
              },
            });
          },
          failure: deletionFailure,
        });
      case "captures":
        return capturesScreen(app.captures.ports());
      default:
        throw new Error(`There is no screen ${name}`);
    }
  }
  const screen = make();
  return {
    screen,
    close() {
      for (const off of offs) off();
    },
  };
}
