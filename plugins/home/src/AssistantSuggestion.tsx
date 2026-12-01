// The home page's offer to connect an AI assistant, while a workspace is new and an assistant can
// reach it: a cloud workspace (the hosted MCP server) or a folder (the one on this computer). This
// browser's own workspace cannot be reached until it moves to the cloud, so it is not offered there.
// Opens Settings → Agents & API; dismissable on this device, per workspace.
import { useApp, useDeviceSetting } from "@lydie/plugin-api";
import type { AppApi } from "@lydie/plugin-api";
import {
  Button,
  CloseRegular,
  focusRingInsetClass,
  RobotRegular,
  sidebarSectionTitleClass,
} from "@lydie/plugin-api/ui";
import { useId } from "react";

export const dismissedAssistantKey = (workspaceId: string) => `assistantDismissed:${workspaceId}`;

export function assistantReachable(app: Pick<AppApi, "workspace" | "services">): boolean {
  return app.workspace.mode === "synced" || Boolean(app.services?.vault);
}

export function AssistantSuggestion() {
  const app = useApp();
  const [dismissed, setDismissed] = useDeviceSetting<boolean>(
    dismissedAssistantKey(app.workspace.workspaceId),
    false,
  );
  const headingId = useId();
  if (dismissed || !assistantReachable(app)) return null;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1">
      <h2 id={headingId} className={`px-3 ${sidebarSectionTitleClass}`}>
        Connect an AI assistant
      </h2>
      <div className="group relative flex h-9 items-center rounded-lg text-sm hover:bg-gray-950/3">
        <button
          type="button"
          onClick={() => app.overlays.open("settings", { page: "agents" })}
          className={`flex h-full w-full min-w-0 items-center gap-2.5 rounded-lg px-3 pr-10 text-left ${focusRingInsetClass}`}
        >
          <span className="-mx-1 flex size-6 shrink-0 items-center justify-center rounded-md bg-paper text-[15px] text-gray-900 shadow-surface">
            <RobotRegular />
          </span>
          <span className="shrink-0 font-medium text-gray-900">Connect Claude</span>
          <span className="truncate text-gray-400">
            or another assistant, to read and edit your notes
          </span>
        </button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss connecting an assistant"
          tooltip="Dismiss"
          tooltipOptions={{ placement: "top", offset: 8 }}
          onPress={() => setDismissed(true)}
          className="absolute right-2 text-gray-500 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-gray-950/5 hover:text-gray-700 pointer-coarse:opacity-100 pressed:bg-gray-950/8"
        >
          <CloseRegular className="size-3.5" />
        </Button>
      </div>
    </section>
  );
}
