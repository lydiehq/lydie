// The definition loaders compared: the same problems at the same paths in the same order, and the
// same matches of every pattern in the definitions.
import { mutateDefinition } from "./generate-definition";
import type { Native } from "./native";
import type { Plume } from "./plume";
import { definitionTexts } from "./plume";
import { Random } from "./random";
import type { Json } from "./runner";

type Problem = [path: string, message: string | null];

// The loader's own words. The shape's are Zod's, a pattern's and a schema's the libraries'.
const OWN =
  /no such role|the schema has no|has no attribute|bound already|takes no such|needs the role|there twice|is the (?:engine|host)'s|is no container|already$|there is no command/;

const problem = (path: string, message: string): Problem => [
  path,
  OWN.test(message) ? message : null,
];

export function problemsOf(plume: Plume, text: string): Problem[] {
  try {
    plume.definition.readDefinition(text);
    return [];
  } catch (error) {
    const { issues } = error as { issues?: { path: string; message: string }[] };
    if (!issues) throw error;
    return issues.map(({ path, message }) => problem(path, message));
  }
}

export const nativeProblems = (native: Native, text: string): Problem[] =>
  (JSON.parse(native.call("check", JSON.stringify({ text }))) as [string, string][]).map(
    ([path, message]) => problem(path, message),
  );

export function definitionCase(seed: number): string {
  const random = new Random(seed);
  return mutateDefinition(random, random.pick(Object.values(definitionTexts)));
}

const NOTABLE = [
  ..."*_~=`#>-+[]()|!:$^\\/.,?&'\"{}<>",
  ..."abzAZ019",
  " ",
  "\t",
  "\n",
  "\r",
  "\u00a0",
  "\ufeff",
  "\u2028",
  "\ufffc",
  "\ud83d",
  "\ude00",
  "é",
  "e\u0301",
  "中",
  "1. ",
  "https://a.b/c?d=e",
  "www.x.yz",
  "note",
  "[[",
  "]]",
  "**",
  "==",
  "~~",
  "```",
  "ts",
  "> [!",
  ":::",
];

// A text the pattern could match, but for what its lookarounds and backtracking make of it.
function sample(random: Random, pattern: string): string {
  let at = 0;
  const escaped = (): (() => string) => {
    const kind = pattern[at++]!;
    if (kind === "s") return () => random.pick([" ", "\t", "\n", "\u00a0", "\u2028"]);
    if (kind === "S") return () => random.pick([..."ab*_.é"]);
    if (kind === "d") return () => String(random.int(10));
    if (kind === "w") return () => random.pick([..."aZ0_"]);
    if (kind === "b") return () => "";
    return () => (kind === "n" ? "\n" : kind);
  };
  const one = (): (() => string) => {
    const unit = pattern[at++]!;
    if (unit === "\\") return escaped();
    if (unit === ".") return () => random.pick(NOTABLE);
    if (unit === "^" || unit === "$") return () => "";
    if (unit === "(") {
      const look = /^\?<?[=!]/.test(pattern.slice(at));
      const head = /^\?(?::|<?[=!]|<\w+>)/.exec(pattern.slice(at));
      if (head) at += head[0].length;
      const inside = any();
      at++;
      return look ? () => "" : inside;
    }
    if (unit !== "[") return () => unit;
    const not = pattern[at] === "^";
    if (not) at++;
    const from: (() => string)[] = [];
    while (pattern[at] !== "]") {
      if (pattern[at] === "\\") {
        at++;
        from.push(escaped());
      } else {
        const first = pattern[at++]!;
        if (pattern[at] === "-" && pattern[at + 1] !== "]") {
          const last = pattern[at + 1]!;
          at += 2;
          const [low, high] = [first.charCodeAt(0), last.charCodeAt(0)];
          from.push(() => String.fromCharCode(low + random.int(high - low + 1)));
        } else from.push(() => first);
      }
    }
    at++;
    return not
      ? () => random.pick(random.chance(0.8) ? [..."ab 1é中\ud83d"] : NOTABLE)
      : () => random.pick(from)();
  };
  const all = (): (() => string) => {
    const parts: (() => string)[] = [];
    while (at < pattern.length && pattern[at] !== "|" && pattern[at] !== ")") {
      const part = one();
      const times = /^(?:[*+?]|\{\d+(?:,\d*)?\})\??/.exec(pattern.slice(at))?.[0];
      if (!times) {
        parts.push(part);
        continue;
      }
      at += times.length;
      const [low, high] = times.startsWith("{")
        ? times.slice(1).split(/[,}]/).map(Number)
        : [times.startsWith("+") ? 1 : 0, times.startsWith("?") ? 1 : 5];
      const least = low!;
      const most = high || least + 3;
      parts.push(() => Array.from({ length: least + random.int(most - least + 1) }, part).join(""));
    }
    return () => parts.map((part) => part()).join("");
  };
  const any = (): (() => string) => {
    const options = [all()];
    while (pattern[at] === "|") {
      at++;
      options.push(all());
    }
    return () => random.pick(options)();
  };
  return any()();
}

// Texts a pattern takes or nearly takes, and others made of what the rules are written with.
export function textsFor(random: Random, pattern: string, count: number): string[] {
  const other = () => Array.from({ length: random.int(8) }, () => random.pick(NOTABLE)).join("");
  return Array.from({ length: count }, () => {
    if (random.chance(0.15)) return other();
    let text = (random.chance(0.4) ? other() : "") + sample(random, pattern);
    if (random.chance(0.3)) {
      const place = random.int(text.length + 1);
      const cut = random.int(2);
      text =
        text.slice(0, place) +
        (random.chance(0.5) ? random.pick(NOTABLE) : "") +
        text.slice(place + cut);
    }
    return text;
  });
}

export function patterns(): string[] {
  const all = Object.values(definitionTexts).flatMap((text) =>
    (JSON.parse(text) as { rules: { match: string }[] }).rules.map(({ match }) => match),
  );
  return [...new Set(all)];
}

export function matchesOf(pattern: string, texts: string[]): Json {
  // `d` only adds where the groups are.
  const regex = new RegExp(pattern, "d");
  return texts.map((text) => {
    const found = regex.exec(text);
    return found && [...found.indices!].map((at) => at ?? null);
  });
}

export const nativeMatches = (native: Native, pattern: string, texts: string[]): Json =>
  JSON.parse(native.call("matches", JSON.stringify({ pattern, texts }))) as Json;
