// The one short message over everything: what was just done, or could not be. A newer one takes its
// place. What an action undoes is already done, so a toast that leaves, however it does, does nothing.

export type ToastKind = "info" | "success" | "error";

export type ToastInput = {
  message: string;
  detail?: string;
  kind?: ToastKind;
  action?: { label: string; run: () => void };
};

export type Toast = ToastInput & {
  id: number;
  kind: ToastKind;
  // How often the same message came again while it showed.
  repeats: number;
};

export type ToastState = {
  shown: Toast | null;
  // Fading, under the one that took its place or alone.
  leaving: Toast | null;
  // Counts what opened over it: with each it is drawn anew, on top, and without coming in again.
  raised: number;
};

export type Clock = {
  now: () => number;
  after: (ms: number, run: () => void) => () => void;
};

const systemClock: Clock = {
  now: () => Date.now(),
  after(ms, run) {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

export const EXIT_MS = 200;
// The web's, and longer where there is something to decide.
const PLAIN_MS = 4000;
const ERROR_MS = 6000;
const ACTION_MS = 6000;
// Time to hear it, find the action and press it.
const READER_PLAIN_MS = 10_000;
const READER_ACTION_MS = 30_000;

export function showsFor({ kind, action }: ToastInput, reader: boolean): number {
  if (reader) return action ? READER_ACTION_MS : READER_PLAIN_MS;
  return kind === "error" ? ERROR_MS : action ? ACTION_MS : PLAIN_MS;
}

const isSame = (a: ToastInput, b: ToastInput) =>
  a.message === b.message &&
  a.detail === b.detail &&
  (a.kind ?? "info") === (b.kind ?? "info") &&
  a.action?.label === b.action?.label;

export type Toasts = {
  getSnapshot: () => ToastState;
  subscribe: (listener: () => void) => () => void;
  show: (toast: ToastInput) => void;
  // `at once`: it has already gone from the screen, by a swipe.
  dismiss: (id: number, how?: "fade" | "at once") => void;
  // A finger is on it: the time stands still.
  hold: () => void;
  release: () => void;
  setReader: (on: boolean) => void;
  // A sheet came up over it.
  raise: () => void;
  clear: () => void;
};

export function createToasts(clock: Clock = systemClock): Toasts {
  let state: ToastState = { shown: null, leaving: null, raised: 0 };
  let lastId = 0;
  let reader = false;
  let held = false;
  let left = 0;
  let started = 0;
  let stopTimer: (() => void) | null = null;
  let stopExit: (() => void) | null = null;
  const listeners = new Set<() => void>();

  const set = (next: ToastState) => {
    state = next;
    for (const listener of [...listeners]) listener();
  };

  const pause = () => {
    if (!stopTimer) return;
    stopTimer();
    stopTimer = null;
    left -= clock.now() - started;
  };
  const run = () => {
    if (stopTimer || held || !state.shown) return;
    const { id } = state.shown;
    started = clock.now();
    stopTimer = clock.after(Math.max(0, left), () => {
      stopTimer = null;
      dismiss(id);
    });
  };
  const restart = () => {
    pause();
    if (state.shown) left = showsFor(state.shown, reader);
    run();
  };

  // Makes room for `next`; what showed fades.
  function replace(next: Toast | null, fades: boolean) {
    pause();
    stopExit?.();
    stopExit = null;
    held = false;
    const leaving = fades ? state.shown : null;
    if (leaving)
      stopExit = clock.after(EXIT_MS, () => {
        stopExit = null;
        set({ ...state, leaving: null });
      });
    set({ ...state, shown: next, leaving });
    restart();
  }

  function dismiss(id: number, how: "fade" | "at once" = "fade") {
    if (state.shown?.id === id) replace(null, how === "fade");
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    show(input) {
      const { shown } = state;
      if (shown && isSame(shown, input)) {
        // The new action: the same words can be about another page.
        set({
          ...state,
          shown: { ...shown, ...input, kind: shown.kind, repeats: shown.repeats + 1 },
        });
        restart();
        return;
      }
      replace({ ...input, kind: input.kind ?? "info", id: ++lastId, repeats: 0 }, true);
    },
    dismiss,
    hold() {
      held = true;
      pause();
    },
    release() {
      held = false;
      run();
    },
    setReader(on) {
      if (reader === on) return;
      reader = on;
      restart();
    },
    raise() {
      // Without the one that fades, which would start over.
      if (state.shown) set({ ...state, leaving: null, raised: state.raised + 1 });
    },
    clear() {
      replace(null, false);
    },
  };
}

export const toasts = createToasts();
