import type { Screen } from "@lydie/contract/screens";
import { useState, useSyncExternalStore } from "react";

import type { Backend } from "../backend.ts";
import type { AppApi } from "../plugin.ts";
import { useApp, useBackend, useTab } from "../react.tsx";
import { screenPorts } from "./ports.ts";
import type { ScreenPorts } from "./ports.ts";

export type ScreenTools = ScreenPorts & { app: AppApi; backend: Backend };

export type ScreenDef<Open, State, Action, Effect> = {
  open(open: Open, tools: ScreenTools): Screen<State, Action, Effect>;
  // Outlives the component, as a write or a question can: what it reaches is the app's.
  perform(effect: Effect, tools: { app: AppApi; dispatch: (action: Action) => void }): void;
};

type Session<State, Action> = {
  getState(): State;
  subscribe(listener: () => void): () => void;
  dispatch(action: Action): void;
};

// A driver for as long as someone subscribes. A State can be asked for before that, and React may leave and
// come back (StrictMode), which opens another.
function createSession<State, Action, Effect>(
  open: () => Screen<State, Action, Effect>,
  perform: (effect: Effect, dispatch: (action: Action) => void) => void,
): Session<State, Action> {
  let screen: Screen<State, Action, Effect> | null = null;
  let listeners = 0;
  const current = () => {
    if (!screen) {
      const opened = open();
      // An answer goes to the driver that asked, also when it is closed by then.
      opened.onEffect((effect) => perform(effect, opened.dispatch));
      screen = opened;
    }
    return screen;
  };
  return {
    getState: () => current().state,
    subscribe(listener) {
      const off = current().subscribe(listener);
      listeners++;
      return () => {
        off();
        if (--listeners > 0) return;
        screen?.close();
        screen = null;
      };
    },
    dispatch: (action) => screen?.dispatch(action),
  };
}

// A screen of `@lydie/contract/screens` in a component: its State, and `dispatch` for what a person does.
// `open` is what the screen is opened with, a string or null: another one opens another driver.
export function useScreen<Open extends string | null, State, Action, Effect>(
  def: ScreenDef<Open, State, Action, Effect>,
  open: Open,
): [State, (action: Action) => void] {
  const backend = useBackend();
  const app = useApp();
  const tabId = useTab()?.id ?? null;
  const start = () => ({
    of: { def, open, backend, app, tabId },
    session: createSession(
      () => {
        const scope = () => tabId ?? app.historyScope();
        return def.open(open, { ...screenPorts(backend, scope), app, backend });
      },
      (effect: Effect, dispatch) => def.perform(effect, { app, dispatch }),
    ),
  });
  const [kept, setKept] = useState(start);
  const { of } = kept;
  let { session } = kept;
  if (
    of.def !== def ||
    of.open !== open ||
    of.backend !== backend ||
    of.app !== app ||
    of.tabId !== tabId
  ) {
    const next = start();
    session = next.session;
    setKept(next);
  }
  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState);
  return [state, session.dispatch];
}
