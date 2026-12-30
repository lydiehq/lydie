import type { Screen } from "@lydie/contract/screens";
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";

import type { AppApi } from "../plugin.ts";
import { useApp, useBackend, useTab } from "../react.tsx";
import type { ScreenDef } from "./def.ts";
import { screenPorts } from "./ports.ts";

type Session<State, Action, Effect> = {
  getState(): State;
  subscribe(listener: () => void): () => void;
  dispatch(action: Action): void;
  // What `perform` passes on.
  listen(listener: (effect: Effect) => void): () => void;
};

type Opened<Action, Effect> = {
  dispatch(action: Action): void;
  isClosed(): boolean;
  pass(effect: Effect): void;
};

// A driver for as long as someone subscribes. A State can be asked for before that, and React may leave and
// come back (StrictMode), which opens another.
function createSession<State, Action, Effect>(
  open: () => Screen<State, Action, Effect>,
  perform: (effect: Effect, opened: Opened<Action, Effect>) => void,
): Session<State, Action, Effect> {
  let screen: Screen<State, Action, Effect> | null = null;
  let listeners = 0;
  let here: ((effect: Effect) => void) | null = null;
  const current = () => {
    if (!screen) {
      const opened = open();
      opened.onEffect((effect) =>
        perform(effect, {
          // An answer goes to the driver that asked, also when it is closed by then.
          dispatch: opened.dispatch,
          isClosed: () => screen !== opened,
          pass: (passed) => here?.(passed),
        }),
      );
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
    listen(listener) {
      here = listener;
      return () => {
        if (here === listener) here = null;
      };
    },
  };
}

// A screen of `@lydie/contract/screens` in a component: its State, and `dispatch` for what a person does.
// `open` is what the screen is opened with, a string, null or an object that stays the same between
// renders: another one opens another driver.
// `onPassed`: what `def.perform` passes on to the component.
export function useScreen<Open extends string | object | null, State, Action, Effect>(
  def: ScreenDef<Open, State, Action, Effect, AppApi>,
  open: Open,
  onPassed?: (effect: Effect) => void,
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
      (effect: Effect, opened) => def.perform(effect, { app, open, ...opened }),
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
  const passed = useEffectEvent((effect: Effect) => onPassed?.(effect));
  useEffect(() => session.listen((effect) => passed(effect)), [session]);
  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState);
  return [state, session.dispatch];
}
