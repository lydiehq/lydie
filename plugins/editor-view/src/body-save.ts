export type SaveState =
  | { kind: "clean" }
  | { kind: "dirty" }
  // `again`: edits made while this save was on its way, which it does not have.
  | { kind: "saving"; again: boolean }
  | { kind: "failed"; error: unknown };

export type SaveEvent =
  { type: "edit" } | { type: "start" } | { type: "done" } | { type: "fail"; error: unknown };

export function transition(state: SaveState, event: SaveEvent): SaveState {
  switch (event.type) {
    case "edit":
      if (state.kind === "saving") return state.again ? state : { kind: "saving", again: true };
      return state.kind === "dirty" ? state : { kind: "dirty" };
    case "start":
      return state.kind === "dirty" || state.kind === "failed"
        ? { kind: "saving", again: false }
        : state;
    case "done":
      if (state.kind !== "saving") return state;
      return state.again ? { kind: "dirty" } : { kind: "clean" };
    case "fail":
      return state.kind === "saving" ? { kind: "failed", error: event.error } : state;
  }
}

// `write` runs synchronously up to its first await (so a flush on unmount or `pagehide` captures
// the text then) and returns null when there is nothing to write. One save is on its way at a
// time; edits made meanwhile are saved once it has finished. A failed save stays unsaved and goes
// again on the next flush.
export class BodySaver {
  state: SaveState = { kind: "clean" };
  private running: Promise<void> | null = null;

  constructor(
    private write: () => Promise<void> | null = () => null,
    private onError: (error: unknown) => void = () => {},
  ) {}

  // The view's latest writer (it closes over the render's state).
  connect(write: () => Promise<void> | null, onError: (error: unknown) => void): void {
    this.write = write;
    this.onError = onError;
  }

  get unsaved(): boolean {
    return this.state.kind !== "clean";
  }

  edit(): void {
    this.state = transition(this.state, { type: "edit" });
  }

  // Nothing to keep: the editor took someone else's body.
  reset(): void {
    if (this.state.kind !== "saving") this.state = { kind: "clean" };
  }

  flush(): Promise<void> {
    if (this.running) return this.running;
    if (this.state.kind !== "dirty" && this.state.kind !== "failed") return Promise.resolve();
    this.state = transition(this.state, { type: "start" });
    let pending: Promise<void> | null;
    try {
      pending = this.write();
    } catch (error) {
      this.state = transition(this.state, { type: "fail", error });
      this.onError(error);
      return Promise.resolve();
    }
    if (!pending) {
      this.state = transition(this.state, { type: "done" });
      return Promise.resolve();
    }
    const run = pending.then(
      () => {
        this.state = transition(this.state, { type: "done" });
      },
      (error: unknown) => {
        this.state = transition(this.state, { type: "fail", error });
        this.onError(error);
      },
    );
    this.running = run.then(() => {
      this.running = null;
      if (this.state.kind === "dirty") return this.flush();
    });
    return this.running;
  }
}
