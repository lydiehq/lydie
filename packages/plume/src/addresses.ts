// The web addresses in a text, as the web editor finds them when it is pasted (linkifyjs, which
// TipTap's Link asks).
import endings from "./top-level-domains.json";

export type Address = { from: number; to: number; href: string };

const LABEL = String.raw`[\p{L}\p{N}]+(?:-+[\p{L}\p{N}]+)*`;
const HOST = `${LABEL}(?:\\.${LABEL})+`;
const LOCAL = String.raw`[\p{L}\p{N}&'*\\\x60^$=\-{}%|+#?/~_]`;
// A scheme with what follows, a mail address, or a name with an ending, a port and a path.
const FOUND = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:(?<whole>(?:https?|ftps?):\/\/\S+|mailto:\S+)|` +
    `(?<mail>${LOCAL}+(?:\\.${LOCAL}+)*@${HOST})|` +
    String.raw`(?<host>${HOST})(?<rest>(?::\d+)?(?:[/?#]\S*)?))`,
  "giu",
);
// What an address cannot end in.
const TRAILING = /['",.:;!?<>{}[\]()（）「」『』＜＞]/;
const PAIRS: Record<string, string> = {
  ")": "(",
  "]": "[",
  "}": "{",
  ">": "<",
  "）": "（",
  "」": "「",
  "』": "『",
  "＞": "＜",
};
const ENDINGS = new Set<string>(endings);

const count = (text: string, char: string) => text.split(char).length - 1;

function trimmed(text: string): string {
  let end = text.length;
  for (; end > 0 && TRAILING.test(text[end - 1]!); end--) {
    const open = PAIRS[text[end - 1]!];
    // "…/a_(b)" ends in its own bracket.
    const held = text.slice(0, end);
    if (open && count(held, open) >= count(held, text[end - 1]!)) break;
  }
  return text.slice(0, end);
}

// As much of a name as ends in a known ending: "a.co" of "a.co-b", null without one.
function named(host: string): string | null {
  for (
    let end = host.length;
    end > 0;
    end = Math.max(...[".", "-"].map((at) => host.lastIndexOf(at, end - 1)))
  ) {
    const part = host.slice(0, end);
    const dot = part.lastIndexOf(".");
    if (dot > 0 && ENDINGS.has(part.slice(dot + 1).toLowerCase())) return part;
  }
  return null;
}

export function addressesIn(text: string): Address[] {
  const found: Address[] = [];
  FOUND.lastIndex = 0;
  for (let match = FOUND.exec(text); match; match = FOUND.exec(text)) {
    const { whole, mail, host, rest = "" } = match.groups!;
    let address = "";
    let href = "";
    if (whole !== undefined) {
      address = trimmed(whole);
      if (/^(?:[a-z]+:\/\/|mailto:)./i.test(address)) href = address;
    } else if (mail !== undefined) {
      address = named(mail) ?? "";
      if (address.includes("@")) href = `mailto:${address}`;
    } else if (host !== undefined) {
      const name = named(host);
      address = name === host ? trimmed(host + rest) : (name ?? "");
      if (name) href = `https://${address}`;
    }
    if (!href) {
      // What is after a part that is none may be one.
      const next = /[^\p{L}\p{N}]/u.exec(match[0]);
      FOUND.lastIndex = match.index + (next ? next.index + 1 : match[0].length);
      continue;
    }
    found.push({ from: match.index, to: match.index + address.length, href });
    FOUND.lastIndex = match.index + address.length;
  }
  return found;
}
