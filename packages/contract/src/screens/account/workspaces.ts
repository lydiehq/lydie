import { cutText } from "../../cut-text.ts";
import { createQuestions, failed } from "../pages/questions.ts";
import { syncLine } from "../pages/status.ts";
import type { SyncState } from "../pages/status.ts";
import { createScreen } from "../screen.ts";
import type { LiveEntry, Screen } from "../screen.ts";
import type { WorkspacesAction, WorkspacesEffect, WorkspacesState } from "./contract.ts";

export type KeptText = { documentId: string; text: string };

export type WorkspacesContext = {
  // "expired": the server ended the sign-in; what is written waits on the phone.
  account: { status: "signed-in" | "expired"; id: string; email: string } | null;
  // The hosted workspace that is open; null on the notes on this phone.
  open: string | null;
  sync: SyncState | null;
  outdated: boolean;
  // Why the server did not take changes, each in words.
  refused: readonly string[];
  // How much other apps sent that is not saved.
  waiting: number;
  // What went wrong with sync, in lines.
  diagnostics: readonly string[];
};
export type WorkspacesPorts = {
  context: LiveEntry<WorkspacesContext>;
  list(): Promise<readonly { id: string; name: string }[]>;
  // Closes the one that is open first, and the screens with it.
  open(workspace: string | null): Promise<void>;
  // False when some changes were not sent and `discard` was not said.
  signOut(options: { discard: boolean }): Promise<boolean>;
  dismissRefused(): void;
  // Of the workspace that is open; null where no page can go without its writer.
  kept: {
    read(): Promise<readonly KeptText[]>;
    subscribe(listener: () => void): () => void;
    discard(documentId: string): Promise<void>;
  } | null;
  // The web app, which has the settings of an account; null for a build that names none.
  webUrl: string | null;
  report(what: string, error: unknown): void;
};
export type WorkspacesScreen = Screen<WorkspacesState, WorkspacesAction, WorkspacesEffect>;

export const UPDATE = {
  text: "Update Lydie to keep syncing. This version is too old for Lydie Cloud. What you change until then is kept on this phone and sent after the update, and the notes on this phone work as before.",
  button: "Update Lydie",
};
const EXCERPT = 120;

type Listed =
  | { kind: "loading" }
  | { kind: "loaded"; workspaces: readonly { id: string; name: string }[] }
  | { kind: "failed" };

// What a person need not do, and what becomes of what they wrote.
function retryLine({ state, reason, pendingOperations, rejected }: SyncState): string {
  if (
    state !== "error" ||
    rejected > 0 ||
    (reason && !["upload", "download", "checkpoint"].includes(reason))
  )
    return "";
  const kept =
    pendingOperations === 0
      ? "Everything you wrote here has been sent."
      : `${pendingOperations} ${pendingOperations === 1 ? "change is" : "changes are"} kept on this phone until then.`;
  return `. Lydie tries again by itself. ${kept}`;
}

export function workspacesScreen(ports: WorkspacesPorts): WorkspacesScreen {
  const { context, kept: texts, webUrl, report } = ports;
  const deletion = () =>
    webUrl && context.getSnapshot().account?.status === "signed-in"
      ? `${webUrl.replace(/\/$/, "")}/settings/account`
      : null;
  return createScreen<WorkspacesState, WorkspacesAction, WorkspacesEffect>(({ send, changed }) => {
    const questions = createQuestions(send);
    let listed: Listed = { kind: "loading" };
    // Whose workspaces were asked for.
    let asked: string | null = null;
    let kept: readonly KeptText[] = [];
    // Another workspace opens, or the account leaves: one of them at a time.
    let leaving = false;
    let signingOut = false;

    const list = () => {
      const { account } = context.getSnapshot();
      const who = account?.status === "signed-in" ? account.id : null;
      if (who === asked) return;
      asked = who;
      listed = { kind: "loading" };
      changed();
      if (who === null) return;
      const done = (next: Listed) => {
        if (asked !== who) return;
        listed = next;
        changed();
      };
      ports.list().then(
        (workspaces) => done({ kind: "loaded", workspaces }),
        () => done({ kind: "failed" }),
      );
    };
    const readKept = () => {
      texts?.read().then(
        (next) => {
          kept = next;
          changed();
        },
        (error: unknown) => report("Reading kept texts", error),
      );
    };

    const signOut = (discard: boolean) => {
      if (leaving) return;
      leaving = true;
      signingOut = true;
      changed();
      ports
        .signOut({ discard })
        .then(
          (isOut) => {
            if (!isOut)
              questions.ask(
                {
                  message: "Some changes have not been sent",
                  detail: "They are only on this phone. Signing out now deletes them.",
                  confirm: "Delete and sign out",
                  destructive: true,
                },
                () => signOut(true),
              );
          },
          failed(send, "Could not sign out"),
        )
        .finally(() => {
          leaving = false;
          signingOut = false;
          changed();
        });
    };

    return {
      state() {
        const { account, open, sync, outdated, refused, waiting, diagnostics } =
          context.getSnapshot();
        const isIn = account?.status === "signed-in";
        const hasFailed = isIn && listed.kind === "failed" && !outdated;
        return {
          workspaces: [
            {
              id: null,
              name: "Notes on this phone",
              detail: "Only here, never sent to Lydie Cloud",
              selected: open === null,
            },
            ...(isIn && listed.kind === "loaded"
              ? listed.workspaces.map(({ id, name }) => ({
                  id,
                  name,
                  detail: null,
                  selected: id === open,
                }))
              : []),
          ],
          heading: isIn ? "Lydie Cloud" : null,
          loading: isIn && listed.kind === "loading",
          message: hasFailed ? "Your workspaces could not be listed. Check your connection." : null,
          retry: hasFailed ? "Try again" : null,
          update: outdated ? UPDATE : null,
          sync: sync && !outdated ? [syncLine(sync), retryLine(sync)].join("") : null,
          refused:
            sync && sync.rejected > 0
              ? { reasons: [...new Set(refused)], button: "Dismiss" }
              : null,
          kept: kept.map(({ documentId, text }) => ({
            id: documentId,
            text: `From a page that is gone, not sent: “${cutText(text, EXCERPT)}”`,
          })),
          account:
            account &&
            (isIn
              ? `Signed in as ${account.email}`
              : `Your sign-in as ${account.email} has ended. Changes are kept on this phone until you sign in again.`),
          signIn: !account ? "Sign in to Lydie Cloud" : isIn ? null : "Sign in again",
          canSignOut: account !== null,
          signingOut,
          diagnostics: [...diagnostics],
          sharing:
            "Share a link, text, a photo or a file from another app and choose Lydie. It becomes a page.",
          waiting:
            waiting > 0
              ? `${waiting} shared ${waiting === 1 ? "item is" : "items are"} not saved`
              : null,
          deleteAccount: deletion() && "Delete account…",
        };
      },
      dispatch(action) {
        switch (action.type) {
          case "pickWorkspace": {
            const workspace = action.workspace ?? null;
            const isListed =
              workspace === null ||
              (listed.kind === "loaded" && listed.workspaces.some(({ id }) => id === workspace));
            if (leaving || !isListed) return;
            // Back on Home first: the screens are made again for the other workspace.
            send({ type: "goHome" });
            if (workspace === context.getSnapshot().open) return;
            leaving = true;
            ports
              .open(workspace)
              .catch(failed(send, "Could not switch"))
              .finally(() => {
                leaving = false;
              });
            return;
          }
          case "retry":
            if (listed.kind !== "failed" || context.getSnapshot().outdated) return;
            asked = null;
            list();
            return;
          case "update":
            if (context.getSnapshot().outdated) send({ type: "openStore" });
            return;
          case "dismissRefused":
            if ((context.getSnapshot().sync?.rejected ?? 0) > 0) ports.dismissRefused();
            return;
          case "shareText": {
            const found = kept.find(({ documentId }) => documentId === action.text);
            if (found) send({ type: "share", text: found.text });
            return;
          }
          case "deleteText":
            if (!kept.some(({ documentId }) => documentId === action.text)) return;
            questions.ask(
              {
                message: "Delete this text?",
                detail: "It is only on this phone.",
                confirm: "Delete",
                destructive: true,
              },
              () => {
                texts?.discard(action.text).then(
                  () => {
                    kept = kept.filter(({ documentId }) => documentId !== action.text);
                    changed();
                  },
                  failed(send, "The text could not be deleted"),
                );
              },
            );
            return;
          case "signOut":
            if (context.getSnapshot().account) signOut(false);
            return;
          case "answer":
            questions.answer(action.ask, action.yes);
            return;
          case "signIn":
            if (context.getSnapshot().account?.status !== "signed-in") send({ type: action.type });
            return;
          case "openCaptures":
            if (context.getSnapshot().waiting > 0) send({ type: action.type });
            return;
          case "deleteAccount": {
            const url = deletion();
            if (url) send({ type: "openLink", url, failed: "Could not open the page" });
          }
        }
      },
      connect() {
        const offs = [
          context.subscribe(() => {
            list();
            changed();
          }),
          texts?.subscribe(readKept),
        ];
        list();
        readKept();
        return () => {
          for (const off of offs) off?.();
        };
      },
    };
  });
}
