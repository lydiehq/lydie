import type { AppLockState } from "@lydie/platform";
// The app lock's ties to the system: Touch ID, and locking when the screen locks, the computer
// sleeps, or there has been no input for the chosen time.
import { powerMonitor, systemPreferences } from "electron";

import { AppLock } from "./app-lock.ts";

const IDLE_CHECK_MS = 15_000;

export function createAppLock(file: string, broadcast: (state: AppLockState) => void): AppLock {
  const mac = process.platform === "darwin";
  // Touch ID is macOS only: elsewhere the state says it is unavailable and nothing prompts.
  const lock = new AppLock({
    file,
    touchIdAvailable: () => mac && systemPreferences.canPromptTouchID(),
    ...(mac ? { promptTouchId: (reason: string) => systemPreferences.promptTouchID(reason) } : {}),
  });
  lock.onChange(broadcast);
  // `lock-screen` comes on macOS and Windows; `suspend` on all three (logind on Linux).
  powerMonitor.on("lock-screen", () => lock.lock());
  powerMonitor.on("suspend", () => lock.lock());
  setInterval(() => {
    // Linux has no `lock-screen` event, but Chromium can tell a locked screen when asked (the
    // desktop's screen saver). The threshold only decides "idle", not "locked".
    if (process.platform === "linux" && powerMonitor.getSystemIdleState(60) === "locked") {
      lock.lock();
    }
    // Wayland compositors that do not report idle time give 0: no idle lock there, never a
    // false one.
    lock.checkIdle(powerMonitor.getSystemIdleTime());
  }, IDLE_CHECK_MS).unref();
  return lock;
}
