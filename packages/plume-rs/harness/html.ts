// The HTML readers and writers compared: the slice each text is read as, and that slice written again.
import { randomHTML } from "./generate-html";
import type { Native } from "./native";
import { definitionTexts } from "./plume";
import type { Plume } from "./plume";
import { Random } from "./random";
import type { Json } from "./runner";

export type HTMLReader = (definition: string, html: string[]) => Json[];

export function jsHTML(plume: Plume): HTMLReader {
  const loaded = new Map<string, ReturnType<Plume["definition"]["loadDocument"]>>();
  return (definition, html) => {
    let own = loaded.get(definition);
    if (!own)
      loaded.set(definition, (own = plume.definition.loadDocument(definitionTexts[definition]!)));
    const { schema } = own;
    return html.map((each) => {
      try {
        const slice = plume.html.readHTML(each, schema);
        const written = plume.html.writeHTML(slice.content);
        return JSON.parse(JSON.stringify([slice.toJSON(), written])) as Json;
      } catch (error) {
        return { error: (error as Error).name };
      }
    });
  };
}

export const nativeHTML =
  (native: Native): HTMLReader =>
  (definition, html) => {
    const input = JSON.stringify({ definition: definitionTexts[definition]!, html });
    const answers = JSON.parse(native.call("html", input)) as Json[];
    // An error's words are not compared.
    return answers.map((each) =>
      each && typeof each === "object" && "error" in each ? { error: each.error! } : each,
    );
  };

export type HTMLCase = { definition: string; html: string[] };

export function htmlCase(seed: number, count = 20): HTMLCase {
  const random = new Random(seed);
  const definition = random.pick(Object.keys(definitionTexts));
  return { definition, html: Array.from({ length: count }, () => randomHTML(random)) };
}

export type HTMLDifference = { definition: string; html: string; want: Json; got: Json };

export function compareHTML(
  reference: HTMLReader,
  other: HTMLReader,
  { definition, html }: HTMLCase,
): HTMLDifference | null {
  const [wanted, given] = [reference(definition, html), other(definition, html)];
  for (const [index, want] of wanted.entries()) {
    const got = given[index]!;
    if (!Bun.deepEquals(want, got)) return { definition, html: html[index]!, want, got };
  }
  return null;
}

export function shrinkHTML(
  reference: HTMLReader,
  other: HTMLReader,
  found: HTMLDifference,
): HTMLDifference {
  let best = found;
  const { definition } = found;
  for (let size = best.html.length >> 1; size >= 1;) {
    let smaller: HTMLDifference | null = null;
    for (let at = 0; at + size <= best.html.length && !smaller; at += Math.max(1, size >> 1)) {
      const html = best.html.slice(0, at) + best.html.slice(at + size);
      smaller = compareHTML(reference, other, { definition, html: [html] });
    }
    if (smaller) best = smaller;
    else size >>= 1;
  }
  return best;
}
