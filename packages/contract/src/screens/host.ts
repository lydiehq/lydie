// A screen over JSON text, for a shell in another language or on another thread.
import { z } from "zod";

import { diff, JsonValue, Patch } from "./patch.ts";
import type { Json } from "./patch.ts";
import type { Screen, ScreenContract } from "./screen.ts";

// From the core. `rev` goes up by one with each `state` and `patch`; a shell that misses one says
// `resync`. Effects go out after the State they came with.
export const CoreMessage = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("state"),
      screen: z.string(),
      version: z.int(),
      rev: z.int(),
      state: JsonValue,
    }),
    z.object({ type: z.literal("patch"), rev: z.int(), patches: z.array(Patch) }),
    z.object({ type: z.literal("effect"), effect: JsonValue }),
    z.object({ type: z.literal("refused"), message: z.string() }),
  ])
  .meta({ id: "CoreMessage" });
export type CoreMessage = z.infer<typeof CoreMessage>;

export const ShellMessage = z
  .discriminatedUnion("type", [
    z.object({ type: z.literal("dispatch"), action: JsonValue }),
    z.object({ type: z.literal("resync") }),
  ])
  .meta({ id: "ShellMessage" });
export type ShellMessage = z.infer<typeof ShellMessage>;

type Options = {
  // Gathers the changes of one turn into one message. Default: a microtask.
  schedule?: (run: () => void) => void;
};

export type ScreenHost = {
  // One message of the shell. Never throws: what cannot be read is `refused`.
  receive(text: string): void;
  close(): void;
};

export function serveScreen<State, A extends z.ZodType, Effect>(
  contract: ScreenContract<z.ZodType, A, z.ZodType>,
  screen: Screen<State, z.output<A>, Effect>,
  post: (text: string) => void,
  { schedule = queueMicrotask }: Options = {},
): ScreenHost {
  let rev = 0;
  let sent: State | null = null;
  let scheduled = false;
  let closed = false;
  const say = (message: CoreMessage) => post(JSON.stringify(message));
  const whole = () => {
    const { state } = screen;
    sent = state;
    const { name, version } = contract;
    say({ type: "state", screen: name, version, rev: ++rev, state: state as Json });
  };
  const flush = () => {
    if (closed) return;
    const { state } = screen;
    if (sent === null) return whole();
    const patches = diff(sent, state);
    sent = state;
    if (patches.length > 0) say({ type: "patch", rev: ++rev, patches });
  };
  const offState = screen.subscribe(() => {
    if (scheduled) return;
    scheduled = true;
    schedule(() => {
      scheduled = false;
      flush();
    });
  });
  whole();
  const offEffect = screen.onEffect((effect) => {
    flush();
    say({ type: "effect", effect: effect as Json });
  });
  return {
    receive(text) {
      try {
        const message = ShellMessage.parse(JSON.parse(text));
        if (message.type === "resync") whole();
        else screen.dispatch(contract.action.parse(message.action));
      } catch (error) {
        say({ type: "refused", message: error instanceof Error ? error.message : String(error) });
      }
    },
    close() {
      closed = true;
      offState();
      offEffect();
      screen.close();
    },
  };
}
