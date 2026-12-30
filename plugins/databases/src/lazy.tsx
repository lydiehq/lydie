// The database views load on first use (they are most of this plugin's code); `preload` fetches
// them once the app is idle, so opening a database does not wait for the network or disk.
import { lazyComponent } from "@lydie/plugin-api";
import { lazy, Suspense } from "react";
import type { ComponentProps } from "react";

import type { DatabaseScreen as Screen } from "./DatabaseScreen.tsx";
import { ScreenSkeleton } from "./skeleton.tsx";

export const DatabaseScreen = lazyComponent<ComponentProps<typeof Screen>>(
  () => import("./DatabaseScreen.tsx").then((m) => m.DatabaseScreen),
  (props) => (
    <ScreenSkeleton compact={props.compact ?? false} fullWidth={props.fullWidth ?? false} />
  ),
);

export function preloadDatabaseViews() {
  const idle =
    (globalThis as { requestIdleCallback?: (fn: () => void) => void }).requestIdleCallback ??
    ((fn: () => void) => setTimeout(fn, 1500));
  idle(() => void DatabaseScreen.preload());
}

// The automations dialog (and a button's actions) loads when it is first opened.
const Automations = lazy(() =>
  import("./AutomationsDialog.tsx").then((m) => ({ default: m.AutomationsDialog })),
);

export function AutomationsOverlay(props: ComponentProps<typeof Automations>) {
  return (
    <Suspense fallback={null}>
      <Automations {...props} />
    </Suspense>
  );
}

const Clips = lazy(() => import("./ClipsDialog.tsx").then((m) => ({ default: m.ClipsDialog })));

export function ClipsOverlay(props: ComponentProps<typeof Clips>) {
  return (
    <Suspense fallback={null}>
      <Clips {...props} />
    </Suspense>
  );
}
