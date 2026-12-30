// `uniqueName` for a folder being filled: the same names, without reading all that are taken for each.
export type TakenNames = {
  add(name: string): void;
  // `ending` stays last, as a file's extension: "photo 1.png".
  claim(name: string, ending?: string): string;
};

export function takenNames(names: Iterable<string> = []): TakenNames {
  const taken = new Set<string>();
  // By name, the first number that may be free: no name is given back.
  const next = new Map<string, number>();
  const add = (name: string) => void taken.add(name.toLowerCase());
  for (const name of names) add(name);
  return {
    add,
    claim(name, ending = "") {
      const key = `${name}/${ending}`.toLowerCase();
      let i = next.get(key) ?? 0;
      let candidate: string;
      do {
        candidate = i === 0 ? `${name}${ending}` : `${name} ${i}${ending}`;
        i++;
      } while (taken.has(candidate.toLowerCase()));
      next.set(key, i);
      add(candidate);
      return candidate;
    },
  };
}
