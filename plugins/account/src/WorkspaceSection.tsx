import { useApp, useWorkspaceImage, useWorkspaceName } from "@lydie/plugin-api";
import { useAccount } from "@lydie/plugin-api/hosted";
import type { HostedWorkspaceSummary, WorkspaceScope } from "@lydie/plugin-api/hosted";
import {
  AddRegular,
  Button,
  CheckRegular,
  CloseRegular,
  CloudRegular,
  ExitRegular,
  focusRingInsetClass,
  FolderOpenRegular,
  SpaceIcon,
  User3Regular,
} from "@lydie/plugin-api/ui";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import clsx from "./clsx.ts";
import { errorMessage } from "./format.ts";
import { toCloud } from "./sign-up.ts";
import { folderHint, MAX_FOLDERS } from "./switch-workspace.tsx";

function Row({
  children,
  icon,
  image,
  glyph,
  onPress,
  current,
  hint,
  testId,
  title,
}: {
  children: ReactNode;
  // The workspace's icon, seeded by its name as the sidebar's is (see WorkspaceMenu).
  icon?: string;
  // Its picture, when it has one.
  image?: string | null | undefined;
  // An action's icon, in the column of the workspace icons.
  glyph?: ReactNode;
  onPress: () => void;
  current?: boolean;
  hint?: ReactNode;
  testId?: string;
  title?: string;
}) {
  // A full-width row of the workspace menu (a dialog of plugin sections, not a react-aria Menu,
  // so no MenuItem), its ring inside so the popover's edge does not clip it.
  return (
    <button
      type="button"
      onClick={onPress}
      title={title}
      aria-current={current ? "true" : undefined}
      data-testid={testId}
      className={clsx(
        "flex h-8 w-full items-center gap-2 px-3 text-left text-sm text-gray-700 hover:bg-gray-950/5",
        focusRingInsetClass,
        current && "font-medium text-gray-900",
      )}
    >
      {icon !== undefined && <SpaceIcon seed={icon} image={image} size={18} />}
      {glyph && (
        <span className="flex size-[18px] shrink-0 items-center justify-center text-base text-gray-500">
          {glyph}
        </span>
      )}
      <span className="min-w-0 grow truncate">{children}</span>
      {hint && <span className="max-w-[50%] shrink-0 truncate text-xs text-gray-400">{hint}</span>}
      {current && <CheckRegular aria-hidden className="size-4 shrink-0 text-gray-600" />}
    </button>
  );
}

function sameScope(a: WorkspaceScope, b: WorkspaceScope) {
  return a.kind === b.kind && (a.kind === "local" || a.workspaceId === b.workspaceId);
}

// The workspace switcher's list: this device's workspaces (this browser's, or recent folders on
// desktop) and the account's cloud ones, plus what makes one or copies this one to the cloud. Switching shows the other
// workspace in this window (a window's workspace is fixed, so the window reopens).
export function WorkspaceSection({ close }: { close: () => void }) {
  const app = useApp();
  const { api, state } = useAccount();
  const [hosted, setHosted] = useState<HostedWorkspaceSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [forgotten, setForgotten] = useState<string[]>([]);
  const currentImage = useWorkspaceImage();
  const currentName = useWorkspaceName();
  const signedIn = state.status === "signed-in";

  useEffect(() => {
    if (!api || !signedIn) return;
    let live = true;
    api
      .workspaces()
      .then((list) => live && setHosted(list))
      .catch((e: unknown) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [api, signedIn]);

  if (!api) return null;
  const go = (scope: WorkspaceScope) => {
    close();
    if (!sameScope(scope, api.scope)) void api.openScope(scope);
  };
  const open = (overlay: string, props?: unknown) => {
    close();
    app.overlays.open(overlay, props);
  };
  // The menu is gone by the time a switch fails, so the error is a toast.
  const run = (action: () => Promise<void>) => {
    close();
    action().catch((e: unknown) =>
      app.notify({
        title: "Could not open the workspace",
        description: errorMessage(e),
        kind: "error",
      }),
    );
  };
  const openFolder = api.openFolder;
  const forget = api.forgetLocalWorkspace;
  const local = api.localWorkspaces().filter((w) => !forgotten.includes(w.id));
  const shown = local.filter((w, i) => i < MAX_FOLDERS || w.current);

  return (
    <div className="flex flex-col py-1" data-testid="workspace-list">
      <div className="px-3 pt-1 pb-1 text-xs font-medium text-gray-500">Workspaces</div>
      {shown.map((w) => {
        const row = (
          <Row
            key={w.id}
            current={w.current}
            hint={w.kind === "browser" ? "This browser" : folderHint(w.path)}
            onPress={() => (w.current ? close() : run(() => api.openLocalWorkspace(w.id)))}
            testId={`workspace-${w.kind}`}
            title={w.path}
            icon={w.name}
          >
            {w.name}
          </Row>
        );
        // A folder open in this window stays listed: the window would have nothing to show.
        if (w.kind !== "folder" || w.current || !forget) return row;
        return (
          <div key={w.id} className="group relative">
            {row}
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`Remove ${w.name} from the list`}
              tooltip="Remove from the list. The folder and its files stay on this computer."
              data-testid="forget-folder"
              className="absolute top-0.5 right-1.5 size-7 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
              onPress={() => {
                setForgotten((ids) => [...ids, w.id]);
                forget(w.id).catch((e: unknown) => {
                  setForgotten((ids) => ids.filter((id) => id !== w.id));
                  app.notify({
                    title: "Could not remove the folder from the list",
                    description: errorMessage(e),
                    kind: "error",
                  });
                });
              }}
            >
              <CloseRegular aria-hidden className="size-3.5" />
            </Button>
          </div>
        );
      })}
      {api.scope.kind === "hosted" && !hosted && (
        <Row current onPress={close} hint="Cloud" icon={currentName} image={currentImage}>
          {currentName}
        </Row>
      )}
      {hosted?.map((w) => {
        const current = api.scope.kind === "hosted" && api.scope.workspaceId === w.id;
        return (
          <Row
            key={w.id}
            current={current}
            hint={w.role === "guest" ? "Guest" : "Cloud"}
            onPress={() => go({ kind: "hosted", workspaceId: w.id })}
            icon={current ? currentName : w.name}
            // The list is fetched once; this window's name and picture are live.
            image={current ? currentImage : w.image}
          >
            {current ? currentName : w.name}
          </Row>
        );
      })}
      {error && <p className="px-3 py-1 text-xs text-red-600">{error}</p>}
      {signedIn && (
        <Row glyph={<AddRegular />} onPress={() => open("account.createWorkspace")}>
          New cloud workspace…
        </Row>
      )}
      {openFolder && (
        <Row glyph={<FolderOpenRegular />} onPress={() => run(openFolder)} testId="open-folder">
          Open folder…
        </Row>
      )}
      {api.scope.kind === "local" && api.handoff && (
        <Row
          glyph={<CloudRegular />}
          onPress={() => open("account.handoff")}
          testId="copy-to-cloud"
        >
          {toCloud(api)}…
        </Row>
      )}
    </div>
  );
}

// The menu's last section, after Settings: sign in, or sign out as its last row.
export function AccountSection({ close }: { close: () => void }) {
  const app = useApp();
  const { api, state } = useAccount();
  if (!api) return null;
  const open = (overlay: string) => {
    close();
    app.overlays.open(overlay);
  };
  return (
    <div className="flex flex-col py-1">
      {/* A session the server refused ("expired") is signed out as far as the person can tell. */}
      {state.status !== "signed-in" ? (
        <Row glyph={<User3Regular />} onPress={() => open("account.signIn")}>
          Sign in…
        </Row>
      ) : (
        <Row
          glyph={<ExitRegular />}
          hint={state.user.email}
          onPress={() => {
            close();
            void api.signOut().then(() => app.notify({ title: "Signed out" }));
          }}
        >
          Sign out
        </Row>
      )}
    </div>
  );
}
