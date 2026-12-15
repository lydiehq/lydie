// Whether the desktop app stays in the system tray once its windows are closed (Windows and Linux).
// Nothing elsewhere: macOS keeps apps in the Dock, and the browser has no app to keep.
import { useApp, useAsyncAction } from "@lydie/plugin-api";
import { SettingsCard, SettingsRow, SettingsSection, Switch } from "@lydie/plugin-api/ui";
import { useEffect, useState } from "react";

export function KeepRunningSection() {
  const app = useApp();
  const control = app.keepRunning;
  const [state, setState] = useState<{ enabled: boolean; trayCertain: boolean } | null>(null);
  const [problem, setProblem] = useState(false);
  useEffect(() => {
    if (!control) return;
    let live = true;
    void control.state().then((next) => live && setState(next));
    return () => {
      live = false;
    };
  }, [control]);
  // One change at a time, so a failure puts back what was there before it.
  const change = useAsyncAction(async (enabled: boolean) => {
    if (!control || !state) return;
    const before = state;
    setProblem(false);
    setState({ ...before, enabled });
    const applied = await control.setEnabled(enabled).catch(() => false);
    if (applied) return;
    setState(before);
    setProblem(true);
  });
  if (!control || !state) return null;
  return (
    <SettingsSection title="Desktop app" description="Applies to this device.">
      <SettingsCard>
        <SettingsRow
          label="Keep Lydie running when its windows are closed"
          description={
            <>
              Lydie stays in the system tray, so quick capture keeps working. Quit it from the tray
              icon.
              {!state.trayCertain &&
                " Your desktop must support tray icons (GNOME needs an extension). If you see none, start Lydie again to get a window back."}
              {problem && (
                <span role="alert" className="block text-red-600">
                  Could not change this setting.
                </span>
              )}
            </>
          }
        >
          <Switch
            aria-label="Keep Lydie running when its windows are closed"
            isSelected={state.enabled}
            onChange={(enabled) => void change.run(enabled)}
          />
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}
