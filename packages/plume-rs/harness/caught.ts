// What an engine or a web editor caught itself in the middle of a change (`safely` in packages/plume/src/safely.ts)
// and went on from: it says so on a line of its own, and nothing else shows it. `nativePlume` says what the native
// engine did in the same way.
export type Caught = { line: string; cause?: Error };

// Returns what ends it.
export function listening(tell: (caught: Caught) => void): () => void {
  const { error } = console;
  console.error = (...said: unknown[]) => {
    const [line] = said;
    if (typeof line !== "string" || !line.startsWith("plume: ")) return error(...said);
    tell({ line, cause: said.find((own) => own instanceof Error) });
  };
  return () => void (console.error = error);
}
