import { expect, it } from "bun:test";

import { actorRef, parseActorRef } from "./entities.ts";

it("actor refs round-trip and keep users as plain ids", () => {
  const actors = [
    { type: "user", id: "u1" },
    { type: "agent", id: "a1", app: "claude", onBehalfOf: "u1" },
    { type: "system", id: "file-bridge" },
  ] as const;
  expect(actors.map(actorRef)).toEqual(["u1", "agent:claude:a1:u1", "system:file-bridge"]);
  for (const actor of actors) expect(parseActorRef(actorRef(actor))).toEqual(actor);
});
