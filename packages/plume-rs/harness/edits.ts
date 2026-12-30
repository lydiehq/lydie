type Replacing = { find: string; replace: string; count?: number };

// A planted bug, or a change the harness needs, whose place in the source is not there any more: nothing
// was tried, so it says nothing of what the comparison finds.
export class Stale extends Error {
  override name = "Stale";
}

export function edited(text: string, { find, replace, count = 1 }: Replacing, file: string) {
  const parts = text.split(find);
  if (parts.length !== count + 1)
    throw new Stale(`${parts.length - 1} times in ${file}, not ${count}: ${find}`);
  return parts.join(replace);
}
