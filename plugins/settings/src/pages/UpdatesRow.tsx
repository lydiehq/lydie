// Settings → About's "Updates" row (desktop): where the updater is, and a way to check now,
// restart into a downloaded version, or reach the release a build cannot install by itself.
import type { Updater, UpdateState } from "@lydie/plugin-api";
import { Button, Link, SettingsRow } from "@lydie/plugin-api/ui";
import { useState, useSyncExternalStore } from "react";

type Props = { updater: Updater };

export function UpdatesRow({ updater }: Props) {
  const state = useSyncExternalStore(
    (listener) => updater.onStateChange(listener),
    () => updater.state(),
  );
  const [asked, setAsked] = useState(false);

  const checkNow = async () => {
    setAsked(true);
    await checkAndDownload(updater);
  };

  return (
    <SettingsRow label="Updates" description={describe(state, asked)}>
      <span data-testid="about-updates" data-status={state.status}>
        {action(state, updater, checkNow)}
      </span>
    </SettingsRow>
  );
}

// A check from here also downloads what it finds, as the background check does. Outside the
// component: React Compiler does not take a conditional inside try/catch.
async function checkAndDownload(updater: Updater) {
  try {
    await updater.check();
    const found = updater.state();
    if (found.status === "available" && found.installable) await updater.download();
  } catch {
    // The updater's state says what went wrong.
  }
}

function describe(state: UpdateState, asked: boolean): string {
  switch (state.status) {
    case "checking":
      return "Checking for a new version…";
    case "available":
      return state.installable
        ? `Lydie ${state.version} is out.`
        : `Lydie ${state.version} is out. This build cannot install updates by itself: download it and replace the app.`;
    case "downloading":
      return `Downloading the new version… ${Math.round(state.percent)}%`;
    case "downloaded":
      return `Lydie ${state.version} is ready. It installs when you restart or quit Lydie.`;
    case "not-available":
      return "Lydie is up to date.";
    case "error":
      return asked
        ? `Could not check for updates: ${state.message}`
        : "Lydie checks for new versions every few hours.";
    case "idle":
    case "disabled":
      return "Lydie checks for new versions every few hours.";
  }
}

function action(state: UpdateState, updater: Updater, checkNow: () => Promise<void>) {
  switch (state.status) {
    case "downloaded":
      return (
        <Button variant="primary" size="sm" onPress={() => updater.restartToUpdate()}>
          Restart to update
        </Button>
      );
    case "available":
      if (!state.installable && state.releaseUrl) {
        return (
          <Link href={state.releaseUrl} target="_blank" rel="noreferrer" className="text-sm">
            Download
          </Link>
        );
      }
      return (
        <Button variant="secondary" size="sm" onPress={() => void updater.download()}>
          Download
        </Button>
      );
    case "checking":
    case "downloading":
      return (
        <Button variant="secondary" size="sm" isPending>
          Check for updates
        </Button>
      );
    default:
      return (
        <Button variant="secondary" size="sm" onPress={() => void checkNow()}>
          {state.status === "error" ? "Try again" : "Check for updates"}
        </Button>
      );
  }
}
