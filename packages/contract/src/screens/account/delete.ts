import { createQuestions } from "../pages/questions.ts";
import { createScreen } from "../screen.ts";
import type { LiveEntry, Screen } from "../screen.ts";
import type { DeleteAccountAction, DeleteAccountEffect, DeleteAccountState } from "./contract.ts";
import { UPDATE } from "./workspaces.ts";

// What shows that the person asking is the account's owner. Null: nothing this phone can ask for.
export type AccountConfirmation = "password" | "apple" | "google" | null;

export type DeleteAccountPorts = {
  context: LiveEntry<{
    // Null: nobody is signed in, or the sign-in ended.
    account: { email: string; twoFactor: boolean } | null;
    outdated: boolean;
  }>;
  // Also what finds out that there is no connection, before anything is asked.
  confirmation(): Promise<AccountConfirmation>;
  // False when the person changed their mind. Rejects with why, in words, while the account is there.
  deleteAccount(input: {
    confirmation: AccountConfirmation;
    password: string | null;
    code: string | null;
  }): Promise<boolean>;
  failure(error: unknown): string;
  // What the words call where they are read.
  device?: "phone" | "device";
};
export type DeleteAccountScreen = Screen<
  DeleteAccountState,
  DeleteAccountAction,
  DeleteAccountEffect
>;

const notes = (email: string, device: string) => [
  `${email} is deleted, with the cloud workspaces only you are in, your sign-ins, API tokens, connected apps and backups. This cannot be undone.`,
  "You leave the workspaces you share with others, and your private pages there are deleted. Pages you wrote for others stay. If you own a workspace with other members, transfer it or delete it first.",
  `On this ${device}, everything from Lydie Cloud goes, also changes that were not sent. The notes on this ${device} are not part of the account and stay until you delete them yourself.`,
];

export function deleteAccountScreen(ports: DeleteAccountPorts): DeleteAccountScreen {
  const { context, device = "phone" } = ports;
  return createScreen<DeleteAccountState, DeleteAccountAction, DeleteAccountEffect>(
    ({ send, changed }) => {
      const questions = createQuestions(send);
      let asked: "loading" | "offline" | { by: AccountConfirmation } = "loading";
      let pending = false;
      let error: string | null = null;
      let isGone = false;

      const ask = () => {
        asked = "loading";
        changed();
        ports.confirmation().then(
          (by) => {
            asked = { by };
            changed();
          },
          () => {
            asked = "offline";
            changed();
          },
        );
      };
      const run = (input: { password: string | null; code: string | null }) => {
        if (pending || typeof asked === "string") return;
        pending = true;
        error = null;
        changed();
        ports
          .deleteAccount({ confirmation: asked.by, ...input })
          .then(
            (deleted) => {
              if (deleted)
                send({
                  type: "deleted",
                  message: "Your account was deleted",
                  detail: `Everything from Lydie Cloud is gone from this ${device}. The notes on this ${device} are still here.`,
                });
            },
            (reason: unknown) => {
              error = ports.failure(reason);
            },
          )
          .finally(() => {
            pending = false;
            changed();
          });
      };
      // This screen is about an account that is signed in: it was deleted, or the sign-in ended.
      const follow = () => {
        if (!context.getSnapshot().account && !isGone) {
          isGone = true;
          send({ type: "goHome" });
        }
        changed();
      };

      return {
        state() {
          const { account, outdated } = context.getSnapshot();
          const by = typeof asked === "string" ? null : asked.by;
          const provider = by === "apple" || by === "google" ? by : null;
          const phase = outdated ? "outdated" : typeof asked === "string" ? asked : "ready";
          return {
            notes: account ? notes(account.email, device) : [],
            phase,
            message:
              phase === "offline"
                ? "Lydie could not be reached. Deleting your account needs a connection, so nothing was deleted."
                : phase === "ready" && provider
                  ? "Sign in once more to delete the account."
                  : null,
            retry: phase === "offline" ? "Try again" : null,
            update: outdated ? UPDATE : null,
            password: phase === "ready" && by === "password",
            code:
              phase === "ready" && account?.twoFactor
                ? "Code from your authenticator app, or a backup code"
                : null,
            provider: phase === "ready" ? provider : null,
            button: provider === "google" ? "Continue with Google" : "Delete account",
            pending,
            error,
          };
        },
        dispatch(action) {
          switch (action.type) {
            case "retry":
              if (asked === "offline" && !context.getSnapshot().outdated) ask();
              return;
            case "deleteAccount": {
              const { password = null, code = null } = action;
              const { account, outdated } = context.getSnapshot();
              if (pending || outdated || !account || typeof asked === "string") return;
              if ((asked.by === "password" && !password) || (account.twoFactor && !code?.trim()))
                return;
              questions.ask(
                {
                  message: "Delete your account?",
                  detail: "This cannot be undone.",
                  confirm: "Delete account",
                  destructive: true,
                },
                () => run({ password, code }),
              );
              return;
            }
            case "update":
              if (context.getSnapshot().outdated) send({ type: "openStore" });
              return;
            case "answer":
              questions.answer(action.ask, action.yes);
          }
        },
        connect() {
          const off = context.subscribe(follow);
          if (context.getSnapshot().account) ask();
          follow();
          return off;
        },
      };
    },
  );
}
