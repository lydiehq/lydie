import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { equalityDeep } from "lib0/function";

import type { AwarenessLike } from "./binding";

type State = Record<string, unknown>;
type Changes = { added: number[]; updated: number[]; removed: number[] };

// y-protocols' numbers: others forget a client they have not heard from for 30 seconds, so it
// says it is still there every 15.
const OUTDATED = 30_000;

// y-protocols' Awareness, on the wire and in what it keeps, without its timer (a bare JavaScript
// context has none): `tick` does what the timer did. `takeLocal` is this client's own state as an
// update when it changed since last asked; what other clients say is never passed on.
export class ReplicaAwareness implements AwarenessLike {
  private states = new Map<number, State>();
  private meta = new Map<number, { clock: number; heard: number }>();
  private listeners = new Set<(changes: Changes) => void>();
  private dirty = false;

  constructor(readonly clientID: number) {
    this.setLocalState({});
  }

  getStates() {
    return this.states;
  }

  getLocalState(): State | null {
    return this.states.get(this.clientID) ?? null;
  }

  setLocalState(state: State | null) {
    const before = this.getLocalState();
    this.advance(Date.now());
    if (state) this.states.set(this.clientID, state);
    else this.states.delete(this.clientID);
    const own = [this.clientID];
    if (!state) this.emit({ added: [], updated: [], removed: before ? own : [] });
    else if (!before) this.emit({ added: own, updated: [], removed: [] });
    else if (!equalityDeep(before, state)) this.emit({ added: [], updated: own, removed: [] });
  }

  setLocalStateField(field: string, value: unknown) {
    const state = this.getLocalState();
    if (state) this.setLocalState({ ...state, [field]: value });
  }

  on(_event: "change", listener: (changes: Changes) => void) {
    this.listeners.add(listener);
  }

  off(_event: "change", listener: (changes: Changes) => void) {
    this.listeners.delete(listener);
  }

  // y-protocols' `applyAwarenessUpdate`.
  apply(update: Uint8Array, now = Date.now()) {
    const decoder = decoding.createDecoder(update);
    const changes: Changes = { added: [], updated: [], removed: [] };
    for (let left = decoding.readVarUint(decoder); left > 0; left--) {
      const client = decoding.readVarUint(decoder);
      const clock = decoding.readVarUint(decoder);
      const state = JSON.parse(decoding.readVarString(decoder)) as State | null;
      const known = this.meta.get(client)?.clock ?? 0;
      const before = this.states.get(client);
      if (clock < known || (clock === known && !(state === null && before))) continue;
      if (client === this.clientID) {
        // Someone took this client for gone (or repeats what it said): it says it is here.
        this.meta.set(client, { clock, heard: now });
        if (before) this.advance(now);
        continue;
      }
      this.meta.set(client, { clock, heard: now });
      if (state === null) {
        this.states.delete(client);
        if (before) changes.removed.push(client);
        continue;
      }
      this.states.set(client, state);
      if (!before) changes.added.push(client);
      else if (!equalityDeep(before, state)) changes.updated.push(client);
    }
    this.emit(changes);
  }

  // Says this client is still here when it has been quiet for a while, and forgets others that
  // were quiet for too long.
  tick(now = Date.now()) {
    const own = this.meta.get(this.clientID)!;
    if (this.getLocalState() && now - own.heard >= OUTDATED / 2) this.advance(now);
    const removed: number[] = [];
    for (const [client, { heard }] of this.meta) {
      if (client === this.clientID || !this.states.has(client)) continue;
      if (now - heard >= OUTDATED) removed.push(client);
    }
    for (const client of removed) this.states.delete(client);
    this.emit({ added: [], updated: [], removed });
  }

  takeLocal(): Uint8Array | null {
    if (!this.dirty) return null;
    this.dirty = false;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 1);
    encoding.writeVarUint(encoder, this.clientID);
    encoding.writeVarUint(encoder, this.meta.get(this.clientID)!.clock);
    encoding.writeVarString(encoder, JSON.stringify(this.getLocalState()));
    return encoding.toUint8Array(encoder);
  }

  private advance(now: number) {
    const clock = this.meta.get(this.clientID)?.clock;
    this.meta.set(this.clientID, { clock: clock === undefined ? 0 : clock + 1, heard: now });
    this.dirty = true;
  }

  private emit(changes: Changes) {
    if (!changes.added.length && !changes.updated.length && !changes.removed.length) return;
    for (const listener of this.listeners) listener(changes);
  }
}
