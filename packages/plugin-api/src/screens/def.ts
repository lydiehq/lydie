// How a plugin says what one of its screens is, for whatever draws it: this app's React, or another renderer.
// Without React (AGENTS.md, "What does not need React").
import type { TabPath } from "@lydie/contract";
import type { Screen } from "@lydie/contract/screens";

import type { Backend } from "../backend.ts";
import type { AppCore } from "../plugin-core.ts";
import type { ScreenPorts } from "./ports.ts";

export type ScreenTools<App = AppCore> = ScreenPorts & { app: App; backend: Backend };

export type PerformTools<Open, Action, Effect, App = AppCore> = {
  app: App;
  // To the driver that asked, also when it is closed by then.
  dispatch: (action: Action) => void;
  // What the screen was opened with.
  open: Open;
  // Whether what drew the screen is gone.
  isClosed(): boolean;
  // Hands it to what draws the screen, while it is there: a field to clear, a place to scroll to.
  pass(effect: Effect): void;
};

export type ScreenDef<Open, State, Action, Effect, App = AppCore> = {
  open(open: Open, tools: ScreenTools<App>): Screen<State, Action, Effect>;
  // Outlives what draws the screen, as a write or a question can: what it reaches is the app's.
  perform(effect: Effect, tools: PerformTools<Open, Action, Effect, App>): void;
};

// Of a view: the contract it keeps to (`trash`: its State, Action and Effect are in
// `@lydie/contract/screens`), and its driver over this app.
export type ViewScreen<App = AppCore> = {
  contract: string;
  // What the driver is opened with at a path of the view. Default: null.
  openWith?: (path: TabPath) => string | null;
  // Whoever draws it knows the contract by its name; the registry does not.
  // oxlint-disable-next-line typescript/no-explicit-any
  def: ScreenDef<any, any, any, any, App>;
};
