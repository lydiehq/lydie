// The account's screens (@lydie/contract/screens) over this phone's session. Tokens and what a provider's
// sheet answers stay here.
import {
  capturesScreen,
  deleteAccountScreen,
  signInScreen,
  workspacesScreen,
} from "@lydie/contract/screens";
import type {
  AccountConfirmation,
  CapturesScreen,
  CapturesState,
  DeleteAccountPorts,
  DeleteAccountScreen,
  DeleteAccountState,
  SignInPorts,
  SignInScreen,
  SignInState,
  WorkspacesContext,
  WorkspacesPorts,
  WorkspacesScreen,
  WorkspacesState,
} from "@lydie/contract/screens";
import type { SessionState } from "@lydie/sync";
import { useEffect, useState, useSyncExternalStore } from "react";

import { confirmationFor, deleteAccount, deletionFailure } from "./account-data";
import type { Proof } from "./account-data";
import { capturePorts } from "./capture";
import { widgetTitles } from "./capture-titles";
import { accountChanged, LOCAL, openWorkspace, signOutHere } from "./core";
import type { Core } from "./core-host";
import { UnsentChangesError } from "./hosted-workspace";
import { syncOf, useScreenState } from "./page-hooks";
import { settable } from "./page-ports";
import { useAccount, useCore, useSyncStatus } from "./react";
import { signInFailure } from "./session";
import { appleSignIn, cloud, googleSignIn, hasAppleSignIn } from "./session-native";
import type { Cloud } from "./session-native";

const never = () => () => {};
const no = () => false;
const outdated = {
  getSnapshot: cloud?.session.outdated.get ?? no,
  subscribe: cloud?.session.outdated.subscribe ?? never,
};
const useOutdated = (): boolean => useSyncExternalStore(outdated.subscribe, outdated.getSnapshot);

const NONE: never[] = [];
function useRefused(core: Core): readonly string[] {
  const rejected = core.hosted?.rejected;
  const changes = useSyncExternalStore(rejected?.subscribe ?? never, rejected?.get ?? (() => NONE));
  return changes.map((change) => change.reason.message);
}

const accountOf = (account: SessionState): WorkspacesContext["account"] =>
  account.status === "signed-out"
    ? null
    : { status: account.status, id: account.user.id, email: account.user.email };

const workspacesPorts = ({ hosted }: Core): Omit<WorkspacesPorts, "context"> => ({
  list: async () => (await cloud?.session.workspaces()) ?? [],
  open: (workspaceId) =>
    openWorkspace(workspaceId === null ? LOCAL : { kind: "hosted", workspaceId }),
  signOut: (options) =>
    signOutHere(options).then(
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

export function useWorkspaces(): { state: WorkspacesState; screen: WorkspacesScreen } {
  const core = useCore();
  const now: WorkspacesContext = {
    account: accountOf(useAccount()),
    open: core.hosted?.workspaceId ?? null,
    sync: syncOf(useSyncStatus()),
    outdated: useOutdated(),
    refused: useRefused(core),
  };
  const [context] = useState(() => settable(now));
  const [screen] = useState(() => workspacesScreen({ ...workspacesPorts(core), context }));
  useEffect(() => context.set(now));
  return { state: useScreenState(screen), screen };
}

// Whoever was here before leaves the phone when it is another account.
async function enter(account: Cloud, attempt: () => Promise<unknown>): Promise<boolean> {
  const before = account.session.user()?.id ?? null;
  if (!(await attempt())) return false;
  await accountChanged(before);
  return true;
}

const signInPorts = (account: Cloud): SignInPorts => ({
  outdated,
  email: account.session.user()?.email ?? "",
  providers: hasAppleSignIn ? ["apple", "google"] : ["google"],
  provider: (provider) =>
    enter(account, () => (provider === "apple" ? appleSignIn(account) : googleSignIn(account))),
  signIn: (input) => enter(account, () => account.session.signIn(input)),
  verify: (input) => enter(account, () => account.session.verifySignIn(input)),
  failure: signInFailure,
});

export function useSignIn(account: Cloud): { state: SignInState; screen: SignInScreen } {
  const [screen] = useState(() => signInScreen(signInPorts(account)));
  return { state: useScreenState(screen), screen };
}

async function confirmAs(
  account: Cloud,
  userId: string,
  confirmation: AccountConfirmation,
  password: string | null,
): Promise<Proof | null> {
  const again = { sameUserAs: userId };
  switch (confirmation) {
    case "password":
      return { password: password ?? "" };
    case "apple": {
      const signedIn = await appleSignIn(account, again);
      if (!signedIn) return null;
      const { authorizationCode } = signedIn;
      return authorizationCode ? { appleAuthorizationCode: authorizationCode } : {};
    }
    case "google":
      return (await googleSignIn(account, again)) ? {} : null;
    case null:
      return {};
  }
}

const deletePorts = (account: Cloud): Omit<DeleteAccountPorts, "context"> => ({
  confirmation: async () => confirmationFor(await account.session.signInMethods(), hasAppleSignIn),
  async deleteAccount({ confirmation, password, code }) {
    const userId = account.session.user()?.id;
    if (!userId) return false;
    return deleteAccount({
      session: account.session,
      kv: account.kv,
      confirm: () => confirmAs(account, userId, confirmation, password),
      ...(code ? { code } : {}),
      async leave(id) {
        await accountChanged(id);
        await signOutHere();
      },
    });
  },
  failure: deletionFailure,
});

export function useDeleteAccount(account: Cloud): {
  state: DeleteAccountState;
  screen: DeleteAccountScreen;
} {
  const signedIn = useAccount();
  const now = {
    account:
      signedIn.status === "signed-in"
        ? { email: signedIn.user.email, twoFactor: signedIn.user.twoFactorEnabled === true }
        : null,
    outdated: useOutdated(),
  };
  const [context] = useState(() => settable(now));
  const [screen] = useState(() => deleteAccountScreen({ ...deletePorts(account), context }));
  useEffect(() => context.set(now));
  return { state: useScreenState(screen), screen };
}

export function useCapturesScreen(): { state: CapturesState; screen: CapturesScreen } {
  const core = useCore();
  const [screen] = useState(() =>
    capturesScreen({ queue: capturePorts, widgetTitles: widgetTitles(core) }),
  );
  return { state: useScreenState(screen), screen };
}
