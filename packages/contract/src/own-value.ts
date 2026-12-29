// People name properties, options and pages, also as what every object has ("constructor", "toString"): their
// values are read with this, and never as `record[name]`.
export function ownValue<T>(
  record: Readonly<Record<string, T>> | null | undefined,
  name: string,
): T | undefined {
  return record && Object.hasOwn(record, name) ? record[name] : undefined;
}

// The one name an object cannot be given a value under: assigning it is lost, and so is parsing it.
export const NO_KEY = "__proto__";
