import type { AppApi, CommandDef, PluginContext } from "@lydie/plugin-api";
import type { AccountApi, HostedWorkspaceSummary } from "@lydie/plugin-api/hosted";
import { SpaceIcon } from "@lydie/plugin-api/ui";

import { errorMessage } from "./format.ts";

// Recent folders beyond this many stay on the desktop start screen.
export const MAX_FOLDERS = 6;

const GROUP = "Switch workspace";

// Where a folder is, for telling folders of the same name apart: "~/Documents" for
// "/Users/me/Documents/Notes", "…/Documents" when the parent is deeper.
export function folderHint(path: string | undefined) {
  if (!path) return "Folder";
  const parent = (path.replace(/[/\\][^/\\]*$/, "") || "/").replace(
    /^(\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=$|[/\\])/,
    "~",
  );
  const parts = parent.split(/[/\\]/);
  return parts.length > 2 ? `…/${parts.at(-1)}` : parent;
}

export type SwitchTarget = {
  key: string;
  // As the palette shows it: a name two of them share says where the local one is.
  name: string;
  // The workspace's own name, which its generated icon is drawn from.
  seed: string;
  image: string | null;
  open: () => Promise<void>;
};

// The workspaces this window can switch to, in the workspace menu's order: this device's, then the
// account's cloud ones. Not the one it shows.
export function switchTargets(
  api: AccountApi,
  hosted: readonly HostedWorkspaceSummary[],
): SwitchTarget[] {
  const here = api.scope.kind === "hosted" ? api.scope.workspaceId : null;
  const local = api
    .localWorkspaces()
    .slice(0, MAX_FOLDERS)
    .filter((w) => !w.current);
  const cloud = hosted.filter((w) => w.id !== here);
  const names = [...local, ...cloud].map((w) => w.name);
  const shared = (name: string) => names.indexOf(name) !== names.lastIndexOf(name);
  return [
    ...local.map((w) => {
      const where = w.kind === "browser" ? "this browser" : folderHint(w.path);
      return {
        key: `local:${w.id}`,
        name: shared(w.name) ? `${w.name} (${where})` : w.name,
        seed: w.name,
        image: null,
        open: () => api.openLocalWorkspace(w.id),
      };
    }),
    ...cloud.map((w) => ({
      key: `hosted:${w.id}`,
      name: w.name,
      seed: w.name,
      image: w.image ?? null,
      open: () => api.openScope({ kind: "hosted", workspaceId: w.id }),
    })),
  ];
}

const command = (app: AppApi, target: SwitchTarget): CommandDef => ({
  id: `account.switchWorkspace.${target.key}`,
  // The palette puts the group before a match as a breadcrumb: "Switch workspace › Name".
  title: target.name,
  group: GROUP,
  icon: <SpaceIcon seed={target.seed} image={target.image} size={16} />,
  bindable: false,
  run: () =>
    target.open().catch((e: unknown) =>
      app.notify({
        title: "Could not open the workspace",
        description: errorMessage(e),
        kind: "error",
      }),
    ),
});

// One palette command per workspace to switch to. `refresh` reads the list again: the cloud
// workspaces are fetched, and the last ones known stay until the answer comes.
export function switchWorkspaceCommands(
  ctx: Pick<PluginContext, "app" | "commands">,
  api: AccountApi,
) {
  let hosted: readonly HostedWorkspaceSummary[] = [];
  let registered: { signature: string; dispose: () => void } | null = null;
  let request = 0;
  const register = () => {
    const targets = switchTargets(api, hosted);
    const signature = JSON.stringify(targets.map((t) => [t.key, t.name, t.image]));
    if (registered?.signature === signature) return;
    registered?.dispose();
    const disposers = targets.map((t) => ctx.commands.register(command(ctx.app, t)));
    registered = { signature, dispose: () => disposers.forEach((dispose) => dispose()) };
  };
  const refresh = async () => {
    const mine = ++request;
    if (api.state.get().status !== "signed-in") {
      hosted = [];
      register();
      return;
    }
    register();
    const list = await api.workspaces().catch(() => null);
    if (mine !== request || !list) return;
    hosted = list;
    register();
  };
  return { refresh };
}
