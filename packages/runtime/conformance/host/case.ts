// The object the globals are on: the reference's, a page's, or a native host's.
export type Scope = typeof globalThis;

export type HostCase = {
  global: string;
  name: string;
  // Needs `server.ts`: its address, as "http://localhost:4321".
  needsServer?: true;
  // Null, or what was otherwise.
  run(scope: Scope, server: string): string | null | Promise<string | null>;
};

export const same = (have: unknown, want: unknown): string | null => {
  const [a, b] = [JSON.stringify(have), JSON.stringify(want)];
  return a === b ? null : `want ${b} have ${a}`;
};

// What it throws, by its name; null when it does not.
export const thrown = async (run: () => unknown): Promise<string | null> => {
  try {
    await run();
    return null;
  } catch (error) {
    return (error as Error)?.name ?? String(error);
  }
};

export const after = (scope: Scope, ms: number) =>
  new Promise<void>((resolve) => scope.setTimeout(resolve, ms));

export const hex = (bytes: ArrayBuffer | Uint8Array) =>
  Array.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
