import { describe, expect, test } from "bun:test";

import type { CommandDef, PluginContext, ToastOptions } from "@lydie/plugin-api";
import type {
  AccountApi,
  HostedWorkspaceSummary,
  LocalWorkspaceSummary,
  WorkspaceScope,
} from "@lydie/plugin-api/hosted";

import { switchWorkspaceCommands } from "./switch-workspace.tsx";

const cloud = (id: string, name: string): HostedWorkspaceSummary => ({
  id,
  name,
  role: "owner",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

function harness(options: {
  scope: WorkspaceScope;
  local?: LocalWorkspaceSummary[];
  hosted?: HostedWorkspaceSummary[];
  signedIn?: boolean;
}) {
  const commands: CommandDef[] = [];
  const toasts: ToastOptions[] = [];
  const opened: string[] = [];
  const account = {
    signedIn: options.signedIn ?? true,
    hosted: options.hosted ?? [],
    fail: null as Error | null,
  };
  const app = { notify: (toast: ToastOptions) => void toasts.push(toast) };
  const ctx = {
    app,
    commands: {
      register: (def: CommandDef) => {
        commands.push(def);
        return () => void commands.splice(commands.indexOf(def), 1);
      },
    },
  } as unknown as Pick<PluginContext, "app" | "commands">;
  const api = {
    scope: options.scope,
    state: { get: () => ({ status: account.signedIn ? "signed-in" : "signed-out" }) },
    localWorkspaces: () => options.local ?? [],
    workspaces: async () => account.hosted,
    openLocalWorkspace: async (id: string) => {
      if (account.fail) throw account.fail;
      opened.push(`local:${id}`);
    },
    openScope: async (scope: WorkspaceScope) => {
      opened.push(`${scope.kind}:${scope.workspaceId}`);
    },
  } as unknown as AccountApi;
  const run = (title: string) =>
    commands.find((c) => c.title === title)!.run({ app: app as never, source: "palette" });
  return { commands, toasts, opened, account, run, ...switchWorkspaceCommands(ctx, api) };
}

const titles = (commands: CommandDef[]) => commands.map((c) => `${c.group} › ${c.title}`);

describe("switching workspace from the palette", () => {
  test("a command for every other workspace, this device's first, none for this window's", async () => {
    const h = harness({
      scope: { kind: "hosted", workspaceId: "ws-1" },
      local: [{ id: "browser", name: "My notes", kind: "browser", current: false }],
      hosted: [cloud("ws-1", "Lydie"), cloud("ws-2", "lydie-v2")],
    });
    await h.refresh();
    expect(titles(h.commands)).toEqual([
      "Switch workspace › My notes",
      "Switch workspace › lydie-v2",
    ]);
    expect(h.commands.every((c) => c.bindable === false)).toBe(true);
    await h.run("lydie-v2");
    await h.run("My notes");
    expect(h.opened).toEqual(["hosted:ws-2", "local:browser"]);
  });

  test("signed out: this device's workspaces only, and the cloud ones go on signing out", async () => {
    const h = harness({
      scope: { kind: "local", workspaceId: null },
      local: [
        { id: "a", name: "Notes", kind: "folder", path: "/a/Notes", current: true },
        { id: "b", name: "Journal", kind: "folder", path: "/b/Journal", current: false },
      ],
      hosted: [cloud("ws-1", "Lydie")],
    });
    await h.refresh();
    expect(titles(h.commands)).toEqual(["Switch workspace › Journal", "Switch workspace › Lydie"]);
    h.account.signedIn = false;
    await h.refresh();
    expect(titles(h.commands)).toEqual(["Switch workspace › Journal"]);
  });

  test("the list follows the account: a new workspace appears, an unchanged list is left alone", async () => {
    const h = harness({
      scope: { kind: "hosted", workspaceId: "ws-1" },
      hosted: [cloud("ws-1", "Lydie"), cloud("ws-2", "lydie-v2")],
    });
    await h.refresh();
    const before = h.commands[0];
    await h.refresh();
    expect(h.commands[0]).toBe(before);
    h.account.hosted = [...h.account.hosted, cloud("ws-3", "Studio")];
    await h.refresh();
    expect(titles(h.commands)).toEqual([
      "Switch workspace › lydie-v2",
      "Switch workspace › Studio",
    ]);
  });

  test("workspaces of one name: the one on this device says where it is", async () => {
    const h = harness({
      scope: { kind: "hosted", workspaceId: "ws-1" },
      local: [
        { id: "browser", name: "My notes", kind: "browser", current: false },
        {
          id: "f",
          name: "Journal",
          kind: "folder",
          path: "/Users/me/Documents/Journal",
          current: false,
        },
        { id: "g", name: "Journal", kind: "folder", path: "/Users/me/Journal", current: false },
      ],
      hosted: [cloud("ws-1", "Lydie"), cloud("ws-2", "My notes")],
    });
    await h.refresh();
    expect(h.commands.map((c) => c.title)).toEqual([
      "My notes (this browser)",
      "Journal (~/Documents)",
      "Journal (~)",
      "My notes",
    ]);
  });

  test("a workspace that cannot be opened is a toast", async () => {
    const h = harness({
      scope: { kind: "hosted", workspaceId: "ws-1" },
      local: [{ id: "gone", name: "Old notes", kind: "folder", current: false }],
    });
    await h.refresh();
    h.account.fail = new Error("The folder was moved or deleted.");
    await h.run("Old notes");
    expect(h.toasts).toEqual([
      {
        title: "Could not open the workspace",
        description: "The folder was moved or deleted.",
        kind: "error",
      },
    ]);
  });
});
