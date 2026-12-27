// Where the time goes as a hosted page opens. Only a probe listens (cloud-probe.ts); without one a mark
// does nothing.
export type OpenStep =
  // A finger is on the page's row.
  | "pressed"
  | "pushed"
  // Its screen has mounted.
  | "screen"
  | "body"
  // The copy on this phone has been read.
  | "stored"
  // There is text to show.
  | "text"
  | "attached"
  // The whole state is ready to cross to the native view.
  | "encoded"
  | "shown";

type Listener = (documentId: string, step: OpenStep) => void;

export function markOpen(documentId: string, step: OpenStep): void {
  (globalThis as { __openMarks?: Listener }).__openMarks?.(documentId, step);
}

export function listenToMarks(listener: Listener): () => void {
  const global = globalThis as { __openMarks?: Listener };
  global.__openMarks = listener;
  return () => {
    delete global.__openMarks;
  };
}
