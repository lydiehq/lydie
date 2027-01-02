// A device with one of the peer's rules broken on purpose (LIVE_BREAK), which the fuzz has to notice.
// LIVE_DEVICE=broken.ts LIVE_BREAK=base|agreed|refusal bun scripts/live/fuzz.ts …
import { FolderPeer } from "../../src/index.ts";

type Open = Record<string, (...args: never[]) => unknown>;
const peer = FolderPeer.prototype as unknown as Open;

switch (process.env.LIVE_BREAK) {
  // A file's text is sent without what it was made from.
  case "base": {
    const send = globalThis.fetch;
    const without = (init: RequestInit | undefined): RequestInit | undefined => {
      if (typeof init?.body !== "string") return init;
      const { operations } = JSON.parse(init.body) as {
        operations: { input: { base?: string } }[];
      };
      for (const { input } of operations) delete input.base;
      return { ...init, body: JSON.stringify({ operations }) };
    };
    globalThis.fetch = Object.assign(
      (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
        send(input, String(input).endsWith("/v1/sync/upload") ? without(init) : init),
      send,
    );
    break;
  }
  // What came from elsewhere is written into a file, and what the two agree on stays as it was.
  case "agreed":
    peer.landed = () => {};
    peer.landedText = () => {};
    break;
  // Nobody hears that the workspace did not take an edit.
  case "refusal":
    peer.handedBack = () => {};
    break;
  default:
    throw new Error("LIVE_BREAK is base, agreed or refusal");
}

await import("./device.ts");
