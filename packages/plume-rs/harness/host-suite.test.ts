// `packages/plume-yjs`'s own suite for the collab host, run on the native host through its C ABI: the
// module the suite takes the host from gives this one. `host-suite.ts` runs it.
import { mock } from "bun:test";

import { standardDefinition } from "../../plume/src/standard";
import { nativeEngine, requireLibrary } from "./native";

const native = nativeEngine(requireLibrary());

type Listener = (id: number, base64: string) => void;

function createCollabHost({ schema }: { schema: Parameters<typeof standardDefinition>[0] }) {
  const loaded = native.call("load", JSON.stringify([standardDefinition(schema, "grid")]));
  const { definition } = JSON.parse(loaded) as { definition?: number };
  if (definition === undefined) throw new Error(loaded);
  const call = (method: string, args: unknown[]): string => {
    native.call("clock", String(Date.now()));
    const answer = native.call(method, JSON.stringify(args));
    if (answer.startsWith('{"error"'))
      throw new Error((JSON.parse(answer) as { message: string }).message);
    return answer;
  };
  const host: { [name: string]: unknown } = {
    onUpdate: null as Listener | null,
    state: (...args: unknown[]) => JSON.parse(call("state", args)) as string,
    stateVector: (id: number) => JSON.parse(call("stateVector", [id])) as string,
  };
  const open = (method: string) => (json: string) => {
    const client = crypto.getRandomValues(new Uint32Array(1))[0]!;
    return call(method, [{ ...(JSON.parse(json) as object), client, definition }]);
  };
  for (const method of ["open", "openYjs", "checkYjs"]) host[method] = open(method);
  for (const method of [
    ...["applyUpdate", "applyUpdates", "applyAwareness", "setFocused", "tick", "dispatch"],
    ...["snapshot", "decorate", "more", "find", "changes", "transact", "remote", "close"],
    ...["document", "copy", "quote"],
  ])
    host[method] = (id: number, ...args: unknown[]) => {
      const answer = call(method, [id, ...args]);
      const { yjs = [] } = (answer.startsWith("{") ? JSON.parse(answer) : {}) as { yjs?: string[] };
      for (const update of yjs) (host.onUpdate as Listener | null)?.(id, update);
      return answer;
    };
  return host;
}

void mock.module("../../plume-yjs/src/host", () => ({ createCollabHost }));
const { hostSuite } = await import("../../plume-yjs/test/host-suite");
const { STANDARD } = await import("../../plume-yjs/test/standard");
hostSuite(STANDARD);
