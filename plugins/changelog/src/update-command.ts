import type { ToastOptions, Updater, UpdateState } from "@lydie/plugin-api";

export const UPDATE_COMMAND_TITLE = "Check for updates";

// What running the command does now: a downloaded update only needs the restart.
export function updateCommandTitle(state: UpdateState): string {
  return state.status === "downloaded" ? "Restart to update" : UPDATE_COMMAND_TITLE;
}

type Deps = {
  updater: Updater;
  notify: (toast: ToastOptions) => void;
  openUrl: (url: string) => void;
};

// Checks, downloads what it finds and offers the restart; restarts when an update is already
// downloaded. Each outcome is a toast, since the palette has closed by then.
export async function runUpdateCommand({ updater, notify, openUrl }: Deps): Promise<void> {
  const before = updater.state();
  if (before.status === "downloaded") {
    updater.restartToUpdate();
    return;
  }
  if (before.status === "checking") {
    notify({ title: "Already checking for a new version" });
    return;
  }
  if (before.status === "downloading") {
    notify({ title: "Already downloading the new version" });
    return;
  }

  let failure: string | null = null;
  try {
    await updater.check();
    const found = updater.state();
    if (found.status === "available" && found.installable) {
      notify({ title: `Downloading Lydie ${found.version}…` });
      await updater.download();
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }

  const after = updater.state();
  switch (after.status) {
    case "downloaded":
      notify({
        title: `Lydie ${after.version} is ready`,
        description: "It installs when you restart or quit Lydie.",
        kind: "success",
        action: { label: "Restart", onPress: () => updater.restartToUpdate() },
        duration: Infinity,
      });
      return;
    case "available": {
      if (after.installable) break;
      const { releaseUrl } = after;
      notify({
        title: `Lydie ${after.version} is out`,
        description:
          "This build cannot install updates by itself: download it and replace the app.",
        kind: "info",
        ...(releaseUrl
          ? { action: { label: "Download", onPress: () => openUrl(releaseUrl) } }
          : {}),
        duration: Infinity,
      });
      return;
    }
    case "not-available":
      notify({ title: "Lydie is up to date", kind: "success" });
      return;
    case "error":
      failure = after.message;
      break;
    case "disabled":
      notify({ title: "Updates are off in this build", description: after.reason });
      return;
    case "idle":
    case "checking":
    case "downloading":
      break;
  }
  if (failure) {
    notify({ title: "Could not update Lydie", description: failure, kind: "error" });
  }
}
