// What every screen's driver is, and the ports they share. README.md says why it has this shape.
import type { z } from "zod";

import type { InputOf, OutputOf } from "../define.ts";
import type { OperationId, Operations } from "../registry.ts";
import { shared } from "./patch.ts";

export type ScreenContract<S extends z.ZodType, A extends z.ZodType, E extends z.ZodType> = {
  name: string;
  // Raised by a change an existing shell cannot read (README.md, "Versions").
  version: number;
  state: S;
  action: A;
  effect: E;
};

export type Screen<State, Action, Effect> = {
  // The same object, and the same objects inside it, while what they say is the same.
  readonly state: State;
  // Returns at once and does not throw: what goes wrong comes back as State or an Effect.
  dispatch(action: Action): void;
  subscribe(listener: () => void): () => void;
  // One listener does the effects; those from before it came are kept for it.
  onEffect(listener: (effect: Effect) => void): () => void;
  // Lets go of every query and timer. Writes already begun still finish.
  close(): void;
};

export type LiveEntry<T> = {
  getSnapshot: () => T;
  subscribe: (listener: () => void) => () => void;
};

export type LiveRows<T> = {
  data: readonly T[];
  isLoading: boolean;
  error: Error | undefined;
};

type Database = {
  [K in "moveRow" | "setValues"]: (input: InputOf<Operations[`database.${K}`]>) => Promise<unknown>;
};

// As much of the runtime as screens use.
export type Writer = {
  execute<K extends OperationId>(
    id: K,
    input: InputOf<Operations[K]>,
    // Writes with the same `coalesce` one after the other are one step to undo.
    // `step`: a name to undo it by. Not for what makes or restores something: the runtime refuses that.
    options?: { coalesce?: string; step?: string },
  ): Promise<OutputOf<Operations[K]>>;
  transaction(
    label: string,
    run: (ops: { database: Database }) => Promise<void>,
    options?: { step?: string },
  ): Promise<void>;
  // Without it a toast says what was done and offers no way back.
  history?: { undo(scope?: string, step?: string): Promise<boolean> };
};

// Runs `then` after so long unless it is called off.
export type Wait = (ms: number, then: () => void) => () => void;

export const timeout: Wait = (ms, then) => {
  const timer = setTimeout(then, ms);
  return () => clearTimeout(timer);
};

export type Outbox<Effect> = {
  send(effect: Effect): void;
  onEffect: Screen<unknown, unknown, Effect>["onEffect"];
};

export function createOutbox<Effect>(): Outbox<Effect> {
  let listener: ((effect: Effect) => void) | null = null;
  let waiting: Effect[] = [];
  return {
    send(effect) {
      if (listener) listener(effect);
      else waiting.push(effect);
    },
    onEffect(next) {
      listener = next;
      const missed = waiting;
      waiting = [];
      for (const effect of missed) next(effect);
      return () => {
        if (listener === next) listener = null;
      };
    },
  };
}

type Built<State, Action> = {
  // What the screen shows now, worked out from what is read and kept.
  state(): State;
  dispatch(action: Action): void;
  // Follows what is read until what it returns is called.
  connect(): () => void;
  close?(): void;
};

// A screen of its parts: it reads nothing live until someone subscribes, and its State is there at once
// all the same. What was begun before `close` still finishes, and an answer to it is still taken.
export function createScreen<State, Action, Effect>(
  build: (tools: { send: (effect: Effect) => void; changed: () => void }) => Built<State, Action>,
): Screen<State, Action, Effect> {
  const listeners = new Set<() => void>();
  const outbox = createOutbox<Effect>();
  let state: State | null = null;
  let stale = true;
  let closed = false;
  let leave: (() => void) | null = null;
  const changed = () => {
    stale = true;
    for (const listener of [...listeners]) listener();
  };
  const built = build({ send: outbox.send, changed });
  const current = (): State => {
    if (stale || state === null) {
      stale = false;
      const next = built.state();
      state = state === null ? next : shared(state, next);
    }
    return state;
  };
  return {
    get state() {
      return current();
    },
    dispatch: built.dispatch,
    subscribe(listener) {
      if (closed) return () => {};
      listeners.add(listener);
      if (!leave) {
        leave = built.connect();
        // It may have changed between the first State and now. Working it out is what asks the store, so
        // that does not wait for a shell to look.
        stale = true;
        current();
        changed();
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size > 0) return;
        leave?.();
        leave = null;
      };
    },
    onEffect: outbox.onEffect,
    close() {
      if (closed) return;
      closed = true;
      listeners.clear();
      leave?.();
      leave = null;
      built.close?.();
    },
  };
}
