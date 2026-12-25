// What was just done and how to take it back, shown for a short while. One at a time.
const SHOWN_MS = 6000;

export type UndoNotice = {
  text: string;
  undo: () => void;
  // The workspace it happened in: it does not outlive a move to another.
  owner: unknown;
};

let shown: UndoNotice | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function set(next: UndoNotice | null) {
  clearTimeout(timer);
  shown = next;
  if (next) timer = setTimeout(() => set(null), SHOWN_MS);
  for (const listener of [...listeners]) listener();
}

export const undoNotice = {
  show: (notice: UndoNotice) => set(notice),
  dismiss: () => set(null),
  getSnapshot: () => shown,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};
