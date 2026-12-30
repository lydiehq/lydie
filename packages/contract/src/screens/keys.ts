export type Keys = (id: string) => string;

// Short names for ids that many entries of a list refer to: the thing itself says its id and its key
// once, the entries only the key. The same id has the same key for as long as the screen is open.
export function createKeys(): Keys {
  const known = new Map<string, string>();
  return (id) => {
    let key = known.get(id);
    // From "a" on, so that none reads as a place in a list.
    if (key === undefined) known.set(id, (key = (known.size + 10).toString(36)));
    return key;
  };
}
