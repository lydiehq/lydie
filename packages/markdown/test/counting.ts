import { join } from "node:path";

export type Parser = (text: string) => unknown;
type Counting = {
  parseMdast: Parser;
  parseAsMicromark: Parser;
  // The turns of all loops while `parser` reads `text`.
  turnsOf(parser: Parser, text: string): number;
};

// The parsers of parsers.ts, bundled with micromark, with a count in every loop of the bundle. What
// native code does (a `splice`, a regular expression) is not counted.
export async function countingParsers(): Promise<Counting> {
  const { outputs } = await Bun.build({
    entrypoints: [join(import.meta.dir, "parsers.ts")],
    target: "bun",
  });
  const code = await outputs[0]!.text();
  let loops = 0;
  const counted = code
    .replace(/\bwhile \(/g, "while (turns++, ")
    // As Bun prints a loop: its body in braces, or alone on the next line.
    .replace(/^(\s*for \(.*\))( \{)?$/gm, (_, head: string, brace?: string) => {
      loops++;
      return `${head}${brace ? " { turns++;" : " if (++turns)"}`;
    });
  if (loops !== code.match(/\bfor (await )?\(/g)?.length) throw new Error("A loop is not counted");
  const count =
    "let turns = 0; export const turnsOf = (parser, text) => (turns = 0, parser(text), turns);";
  const url = URL.createObjectURL(new Blob([count, "\n", counted], { type: "text/javascript" }));
  try {
    return (await import(url)) as Counting;
  } finally {
    URL.revokeObjectURL(url);
  }
}
