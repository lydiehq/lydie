// Shared, ref-counted resources (a folder's vault, a hosted workspace's database): opened by the
// first holder (a window), closed when the last one lets go. Electron-free.
import { PlatformError } from "@lydie/platform";

type Slot<H> =
  | { kind: "opening"; holders: Set<string>; ready: Promise<H> }
  | { kind: "open"; holders: Set<string>; ready: Promise<H>; host: H };

export type SlotsOptions<H> = {
  open: (key: string) => Promise<H>;
  close: (key: string, host: H) => Promise<void>;
};

export class Slots<H> {
  private readonly slots = new Map<string, Slot<H>>();
  private readonly holderKey = new Map<string, string>();
  // A key whose last holder went away, until its close finished: opening it again waits for that.
  private readonly closing = new Map<string, Promise<void>>();
  private closed = false;

  constructor(private readonly options: SlotsOptions<H>) {}

  // `holder` keeps `key` open until released; a holder holds one key at a time.
  acquire(key: string, holder: string): Promise<H> {
    if (this.closed) return Promise.reject(new PlatformError("unavailable", "Lydie is quitting"));
    const previous = this.holderKey.get(holder);
    if (previous !== undefined && previous !== key) void this.release(holder);
    let slot = this.slots.get(key);
    if (!slot) slot = this.openSlot(key);
    slot.holders.add(holder);
    this.holderKey.set(holder, key);
    return slot.ready;
  }

  private openSlot(key: string): Slot<H> {
    const before = this.closing.get(key);
    const ready = (async () => {
      await before?.catch(() => {});
      return this.options.open(key);
    })();
    const slot: Slot<H> = { kind: "opening", holders: new Set(), ready };
    this.slots.set(key, slot);
    ready.then(
      (host) => {
        if (this.slots.get(key) === slot) this.slots.set(key, { ...slot, kind: "open", host });
      },
      () => {
        // The next request opens it anew.
        if (this.slots.get(key)?.ready === ready) this.slots.delete(key);
      },
    );
    return slot;
  }

  async release(holder: string): Promise<void> {
    const key = this.holderKey.get(holder);
    if (key === undefined) return;
    this.holderKey.delete(holder);
    const slot = this.slots.get(key);
    if (!slot) return;
    slot.holders.delete(holder);
    if (slot.holders.size > 0) return;
    this.slots.delete(key);
    await this.closeSlot(key, slot);
  }

  private closeSlot(key: string, slot: Slot<H>): Promise<void> {
    const done = (async () => {
      const host = await slot.ready.catch(() => null);
      if (host !== null) await this.options.close(key, host);
    })();
    const tracked = done.finally(() => {
      if (this.closing.get(key) === tracked) this.closing.delete(key);
    });
    this.closing.set(key, tracked);
    return tracked;
  }

  // The host of `key` once it is open (null while opening, closing or failed).
  current(key: string): H | null {
    const slot = this.slots.get(key);
    return slot?.kind === "open" ? slot.host : null;
  }

  keys(): string[] {
    return [...this.slots.keys()];
  }

  // Whether anything is open, opening or still closing.
  busy(): boolean {
    return this.slots.size > 0 || this.closing.size > 0;
  }

  // Closes everything and refuses new holders from then on.
  async closeAll(): Promise<void> {
    this.closed = true;
    const open = [...this.slots.entries()];
    this.slots.clear();
    this.holderKey.clear();
    const closing = [...this.closing.values()];
    await Promise.all([...open.map(([key, slot]) => this.closeSlot(key, slot)), ...closing]);
  }
}
