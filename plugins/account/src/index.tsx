import {
  definePlugin,
  useApp,
  useDeviceSetting,
  useObservable,
  useWorkspaceName,
} from "@lydie/plugin-api";
import { useAccount } from "@lydie/plugin-api/hosted";
import {
  AddRegular,
  Button,
  CloudRegular,
  ExitRegular,
  SidebarNotice,
  StatusBanner,
  User3Regular,
} from "@lydie/plugin-api/ui";
import { useEffect, useState } from "react";

import { continueAfterSignIn } from "./after-sign-in.ts";
import {
  AccountPage,
  CreateWorkspaceDialog,
  HandoffDialog,
  preloadAccountUi,
  SecurityPage,
  SignInDialog,
} from "./lazy.tsx";
import {
  DISMISSED_KEY,
  localNotice,
  readCloud,
  readCopied,
  rememberCloud,
} from "./local-notice.ts";
import { toCloud } from "./sign-up.ts";
import type { SignInProps } from "./SignInDialog.tsx";
import { switchWorkspaceCommands } from "./switch-workspace.tsx";
import { AccountStatusItem } from "./SyncStatus.tsx";
import { watchWorkspaces } from "./watch-workspaces.ts";
import type { WorkspaceList } from "./watch-workspaces.ts";
import { AccountSection, WorkspaceSection } from "./WorkspaceSection.tsx";

export type { SignInProps } from "./SignInDialog.tsx";

// The account's other workspaces when this hosted one is no longer among them (the person was
// removed from it), else null, also while that is unknown (offline).
function useLostAccess(): WorkspaceList {
  const { api } = useAccount();
  const [list, setList] = useState<WorkspaceList>(null);
  const workspaceId = api?.scope.kind === "hosted" ? api.scope.workspaceId : null;
  useEffect(() => {
    if (api && workspaceId) return watchWorkspaces(api, setList);
  }, [api, workspaceId]);
  return list?.some((w) => w.id === workspaceId) ? null : list;
}

// In the sidebar of this browser's own workspace, on a device that has opened a cloud workspace:
// says that these notes are not that workspace, and offers the way there (`local-notice.ts`).
function LocalNotice() {
  const app = useApp();
  const { api, state } = useAccount();
  const [dismissed, setDismissed] = useDeviceSetting<string | null>(DISMISSED_KEY, null);
  const local = api?.localWorkspaces().find((w) => w.current);
  // A folder is the person's own files, and plainly not the cloud.
  if (!api || api.scope.kind !== "local" || local?.kind !== "browser") return null;
  const notice = localNotice({
    status: state.status,
    copied: readCopied(app, local.id),
    cloud: readCloud(app),
    dismissed,
  });
  if (!notice) return null;
  const dismiss = () => setDismissed(notice.kind);
  if (notice.kind === "signed-out") {
    return (
      <SidebarNotice
        title="Signed out"
        onDismiss={dismiss}
        testId="local-notice"
        actions={
          <Button size="xs" variant="secondary" onPress={() => app.overlays.open("account.signIn")}>
            Sign in
          </Button>
        }
      >
        What you write here stays in this browser. Sign in to get back to “{notice.cloud.name}”.
      </SidebarNotice>
    );
  }
  return (
    <SidebarNotice
      title="In this browser only"
      onDismiss={dismiss}
      testId="local-notice"
      actions={
        <>
          <Button
            size="xs"
            variant="secondary"
            onPress={() =>
              void api.openScope({ kind: "hosted", workspaceId: notice.cloud.workspaceId })
            }
          >
            Open “{notice.cloud.name}”
          </Button>
          {api.handoff && (
            <Button size="xs" variant="ghost" onPress={() => app.overlays.open("account.handoff")}>
              {toCloud(api)}…
            </Button>
          )}
        </>
      }
    >
      {notice.kind === "copied"
        ? `“${local.name}” was copied to “${notice.cloud.name}”. What you change here is not added there.`
        : `“${local.name}” is not in Lydie Cloud. “${notice.cloud.name}” is.`}
    </SidebarNotice>
  );
}

// Under the content of a hosted window, only for what needs the person: signed out, a refused
// session, no longer a member of the workspace, or an app too old for the server. Being offline is not here: nothing is at risk,
// and the sync item says so (in the tab row while the sidebar is collapsed).
export function HostedBanner() {
  const app = useApp();
  const { api } = useAccount();
  const details = useObservable(api?.sync?.details);
  const lost = useLostAccess();
  const name = useWorkspaceName();
  // Sync takes the workspace's row away once access has ended, and its name with it.
  const [workspaceName, setWorkspaceName] = useState(name);
  if (name && name !== workspaceName) setWorkspaceName(name);
  if (!details) return null;
  if (lost && api) {
    const next = lost[0];
    return (
      <StatusBanner
        kind="error"
        action={
          <Button
            size="xs"
            variant="secondary"
            onPress={() =>
              void api.openScope(
                next
                  ? { kind: "hosted", workspaceId: next.id }
                  : { kind: "local", workspaceId: null },
              )
            }
          >
            {next ? `Open ${next.name}` : "Open this device's notes"}
          </Button>
        }
      >
        You no longer have access to {workspaceName || "this workspace"}. Changes made here are not
        saved to it. Pick another workspace from the workspace menu.
      </StatusBanner>
    );
  }
  if (details.outdated) {
    // Only the web can update itself here: a reload loads the new version. The desktop app's
    // update offer is in the sidebar footer.
    const reloadTabs = api?.sync?.reloadTabs;
    return (
      <StatusBanner
        kind="warning"
        action={
          reloadTabs ? (
            <Button size="xs" variant="secondary" onPress={() => reloadTabs()}>
              Reload Lydie
            </Button>
          ) : undefined
        }
      >
        This version of Lydie is too old for Lydie Cloud.{" "}
        {reloadTabs ? "Reload to get the new one." : "Update Lydie to keep syncing."} Your changes
        are kept on this device until then.
      </StatusBanner>
    );
  }
  if (details.state === "auth-expired" || details.state === "signed-out") {
    return (
      <StatusBanner
        kind="warning"
        action={
          <Button size="xs" variant="secondary" onPress={() => app.overlays.open("account.signIn")}>
            Sign in
          </Button>
        }
      >
        You are signed out. Changes are kept on this device until you sign in.
      </StatusBanner>
    );
  }
  // Nothing arrives from other devices until it is freed, so it needs the person.
  if (details.stuck) {
    const reloadTabs = api?.sync?.reloadTabs;
    return (
      <StatusBanner
        kind="warning"
        action={
          reloadTabs ? (
            <Button size="xs" variant="secondary" onPress={() => reloadTabs()}>
              Reload Lydie tabs
            </Button>
          ) : undefined
        }
      >
        Sync is not starting, so changes from other devices are not arriving. Another Lydie tab in
        this browser has probably stopped responding.
      </StatusBanner>
    );
  }
  return null;
}

export const accountPlugin = definePlugin({
  id: "account",
  name: "Account and sync",
  description: "Sign in, switch workspaces and copy this device's notes to Lydie Cloud.",
  permissions: ["account"],
  activate(ctx) {
    const { app } = ctx;
    const api = app.services?.account;
    if (!api) return;
    preloadAccountUi();
    ctx.overlays.register({ id: "account.signIn", component: SignInDialog });
    ctx.overlays.register({ id: "account.handoff", component: HandoffDialog });
    ctx.overlays.register({ id: "account.createWorkspace", component: CreateWorkspaceDialog });
    ctx.workspaceMenu.register({ id: "workspaces", order: 10, component: WorkspaceSection });
    // After the settings plugin's row (order 90), so signing out is the menu's last row.
    ctx.workspaceMenu.register({ id: "account", order: 95, component: AccountSection });
    // Last in the sidebar, above the footer; takes no room without a notice.
    ctx.notices.register({ id: "account.notice", order: 10, component: LocalNotice });
    ctx.statusBar.register({
      id: "account",
      align: "right",
      order: 0,
      // In a hosted window this item is the sync indicator (with its details).
      replacesSyncIndicator: api.scope.kind === "hosted",
      component: AccountStatusItem,
    });
    const signedIn = () => api.state.get().status === "signed-in";
    ctx.settings.register({
      id: "account",
      group: "Personal",
      title: "Account",
      order: 10,
      description: "Your account, sync and this device.",
      keywords: ["sign in", "sign out", "email", "cloud"],
      // Signed out, the page only offers to sign in.
      sections: [
        { title: "Plan", keywords: ["lydie cloud", "free", "billing"], when: signedIn },
        { title: "Sync", keywords: ["offline"], when: () => signedIn() && Boolean(api.sync) },
        {
          title: "This workspace",
          keywords: ["cloud", "move", "copy"],
          when: () => signedIn() && api.scope.kind === "local" && Boolean(api.handoff),
        },
        {
          title: "Delete account",
          keywords: ["delete account", "close account", "remove account"],
          when: () => signedIn() && Boolean(api.deleteAccount),
        },
      ],
      component: AccountPage,
    });
    // `settings/security` is linked from the password reset page and mail.
    ctx.settings.register({
      id: "security",
      group: "Personal",
      title: "Security & access",
      order: 15,
      description:
        "How you sign in, and the devices, tokens and apps that can get at your account.",
      keywords: ["password", "access"],
      sections: [
        {
          title: "Signing in",
          keywords: ["two-step verification", "2fa", "authenticator", "password", "security"],
          when: signedIn,
        },
        { title: "Signed-in devices", keywords: ["sessions", "sign out"], when: signedIn },
        { title: "API tokens", keywords: ["api keys", "revoke"], when: signedIn },
        {
          title: "Connected apps",
          keywords: ["oauth", "claude", "chatgpt", "clipper", "revoke", "disconnect"],
          when: signedIn,
        },
      ],
      component: SecurityPage,
    });
    ctx.commands.register({
      id: "account.signIn",
      title: "Sign in",
      icon: <User3Regular />,
      group: "Account",
      bindable: false,
      when: () => api.state.get().status !== "signed-in",
      run: () => app.overlays.open("account.signIn", {} satisfies SignInProps),
    });
    ctx.commands.register({
      id: "account.signOut",
      title: "Sign out",
      icon: <ExitRegular />,
      group: "Account",
      bindable: false,
      when: () => api.state.get().status === "signed-in",
      run: () => api.signOut(),
    });
    ctx.commands.register({
      id: "account.handoff",
      title: api.handoff?.discard
        ? "Move this workspace to the cloud"
        : "Copy this workspace to the cloud",
      icon: <CloudRegular />,
      group: "Account",
      bindable: false,
      when: () => api.scope.kind === "local" && api.handoff !== null,
      run: () => app.overlays.open("account.handoff"),
    });
    ctx.commands.register({
      id: "account.newWorkspace",
      title: "New cloud workspace",
      icon: <AddRegular />,
      group: "Account",
      bindable: false,
      when: () => api.state.get().status === "signed-in",
      run: () => app.overlays.open("account.createWorkspace"),
    });
    const switching = switchWorkspaceCommands(ctx, api);
    // For a local window on this device later: which cloud workspace there is to go back to.
    let toRemember = api.scope.kind === "hosted" ? api.scope.workspaceId : null;
    const unwatch = watchWorkspaces(api, (list) => {
      switching.show(list ?? []);
      const here = list?.find((w) => w.id === toRemember && w.role !== "guest");
      if (!here) return;
      toRemember = null;
      rememberCloud(app, {
        workspaceId: here.id,
        name: here.name,
        at: new Date().toISOString(),
      });
    });
    // Back from signing in with Google (web): finish what the sign-in was for, or say why not.
    const returned = api.takeProviderReturn();
    if (returned) {
      queueMicrotask(() => {
        if (returned.error) {
          app.overlays.open("account.signIn", {
            error: returned.error,
            then: returned.then,
            at: returned.at,
          } satisfies SignInProps);
        } else
          void continueAfterSignIn(app, api, {
            then: returned.then,
            at: returned.at,
            how: "sign-in",
          });
      });
    }
    // Signed in on a device that never got to a cloud workspace: a sign-up whose move to the cloud
    // was interrupted, or whose page closed before it ran. It finishes now, without asking.
    const local = api.localWorkspaces().find((w) => w.current);
    if (
      !returned &&
      !api.wanted &&
      api.scope.kind === "local" &&
      local?.kind === "browser" &&
      api.state.get().status === "signed-in" &&
      !readCloud(app) &&
      !readCopied(app, local.id)
    ) {
      queueMicrotask(() => void continueAfterSignIn(app, api, { then: null, how: "start" }));
    }
    // The window was meant to open a hosted workspace: ask for the sign-in it needs.
    if (api.wanted && !returned) {
      queueMicrotask(() =>
        app.overlays.open("account.signIn", {
          reason:
            "Sign in to open your cloud workspace. Until then this window shows this browser's notes.",
        } satisfies SignInProps),
      );
    }
    return unwatch;
  },
});

export default accountPlugin;
