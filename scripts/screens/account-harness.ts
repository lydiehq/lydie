// The ports of the account's screens for the recordings: a server that answers as the script says.
import {
  capturesScreen,
  deleteAccountScreen,
  signInScreen,
  workspacesScreen,
} from "@lydie/contract/screens";
import type {
  AccountConfirmation,
  DeleteAccountPorts,
  Gate,
  Harness,
  KeptText,
  LiveEntry,
  Script,
  SignInFailure,
  WaitingCapture,
  WorkspacesContext,
} from "@lydie/contract/screens";

type Tools = {
  script: Pick<Script, "screen" | "server">;
  gated<T>(gate: Gate, run: () => Promise<T>): Promise<T>;
  now(): Record<string, unknown>;
  set(next: Record<string, unknown>): void;
  context<T>(make: (from: Record<string, unknown>) => T): LiveEntry<T>;
};
type Refusal = Error & { failure?: SignInFailure };

// Null for a screen that is not one of these.
export function openAccountScreen({
  script: { screen, server = {} },
  gated,
  now,
  set,
  context,
}: Tools): Harness["screen"] | null {
  const answers = [...((server.answers ?? []) as (string | { fails: SignInFailure | string })[])];
  // "ok", "cancelled" or "unsent".
  const answer = () =>
    gated("server", async () => {
      const next = answers.shift() ?? "ok";
      if (typeof next === "string") return next;
      const { fails } = next;
      const error: Refusal = new Error(typeof fails === "string" ? fails : "Refused");
      if (typeof fails !== "string") error.failure = fails;
      throw error;
    });
  const isOk = async () => (await answer()) === "ok";
  const keptNow = () => now().kept as KeptText[];
  const heldNow = () => now().held as WaitingCapture[];

  switch (screen) {
    case "workspaces":
      return workspacesScreen({
        context: context((from) => from as WorkspacesContext),
        list: () =>
          gated("server", async () => server.workspaces as { id: string; name: string }[]),
        open: (workspace) => gated("server", async () => set({ open: workspace })),
        async signOut({ discard }) {
          if ((await answer()) === "unsent" && !discard) return false;
          set({ account: null, open: null, sync: null });
          return true;
        },
        dismissRefused: () =>
          set({ refused: [], sync: { ...(now().sync as object), rejected: 0 } }),
        kept: {
          read: async () => keptNow(),
          subscribe: context((from) => from).subscribe,
          discard: async (id) => set({ kept: keptNow().filter((text) => text.documentId !== id) }),
        },
        report() {},
      });
    case "signIn":
      return signInScreen({
        outdated: context((from) => from.outdated as boolean),
        email: now().email as string,
        providers: ["apple", "google"],
        provider: isOk,
        signIn: isOk,
        verify: isOk,
        failure: (error) =>
          (error as Refusal).failure ?? { kind: "refused", message: (error as Error).message },
      });
    case "deleteAccount":
      return deleteAccountScreen({
        context: context(
          (from) => from as ReturnType<DeleteAccountPorts["context"]["getSnapshot"]>,
        ),
        confirmation: () => gated("server", async () => server.confirmation as AccountConfirmation),
        async deleteAccount() {
          const deleted = await isOk();
          if (deleted) set({ account: null });
          return deleted;
        },
        failure: (error) => (error as Error).message,
      });
    case "captures": {
      const remove = (id: string) =>
        gated("server", async () => set({ held: heldNow().filter((item) => item.id !== id) }));
      return capturesScreen({
        queue: {
          ...context((from) => ({
            busy: Boolean(from.busy),
            held: from.held as WaitingCapture[],
          })),
          async drain() {
            set({ busy: true });
            await gated("server", async () => {}).finally(() => set({ busy: false }));
          },
          redirect: remove,
          discard: remove,
        },
        widgetTitles:
          now().titles === null
            ? null
            : {
                read: async () => now().titles as boolean,
                write: (on) => gated("server", async () => set({ titles: on })),
              },
      });
    }
    default:
      return null;
  }
}
