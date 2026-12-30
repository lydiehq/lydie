// Links and embeds of pages in double brackets, as Obsidian writes them:
// `[[target#heading|alias]]`, `[[target#^block]]`.
export type Reference = {
  target: string;
  heading: string | null;
  blockId: string | null;
  alias: string | null;
};

// Reads the text between `[[` and `]]`.
export function parseReference(inner: string): Reference {
  const pipe = inner.indexOf("|");
  const ref = pipe === -1 ? inner : inner.slice(0, pipe);
  const alias = pipe === -1 ? null : inner.slice(pipe + 1).trim() || null;
  const hash = ref.indexOf("#");
  const target = (hash === -1 ? ref : ref.slice(0, hash)).trim();
  const fragment = hash === -1 ? "" : ref.slice(hash + 1).trim();
  if (fragment.startsWith("^")) {
    return { target, heading: null, blockId: fragment.slice(1) || null, alias };
  }
  return { target, heading: fragment || null, blockId: null, alias };
}

// The text between the brackets. An embed stored before its attributes were split holds all of it
// in `target`, which comes back unchanged.
export function referenceSource(attrs: Reference): string {
  const part = attrs.heading ? `#${attrs.heading}` : attrs.blockId ? `#^${attrs.blockId}` : "";
  return `${attrs.target}${part}${attrs.alias ? `|${attrs.alias}` : ""}`;
}

export function referenceLabel(attrs: Reference): string {
  if (attrs.alias) return attrs.alias;
  const parts = [attrs.target, attrs.heading, attrs.blockId && `^${attrs.blockId}`].filter(Boolean);
  return parts.join(" > ");
}
