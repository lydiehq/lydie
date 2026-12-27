// What every screen's driver is, and the ports they share. README.md says why it has this shape.
import type { z } from "zod";

import type { InputOf } from "../define.ts";
import type { OperationId, Operations } from "../registry.ts";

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
  execute<K extends OperationId>(id: K, input: InputOf<Operations[K]>): Promise<unknown>;
  transaction(label: string, run: (ops: { database: Database }) => Promise<void>): Promise<void>;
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
