import { isChar } from "./lines.ts";

export type KeyPress = { key: string; ctrl?: boolean };

// n: normal, v: visual, o: after an operator, i: insert.
export type MapMode = "n" | "v" | "o" | "i";

export type Mapping = { lhs: KeyPress[]; rhs: KeyPress[]; remap: boolean };

export type VimConfig = {
  maps: Record<MapMode, Mapping[]>;
  // How long the next key of a mapping may take, in milliseconds.
  timeoutlen: number;
  // Yanks go to the system clipboard, and what is copied elsewhere is what `p` puts.
  clipboard: boolean;
};

export type Skipped = { line: number; text: string; reason: string };

export const emptyConfig = (): VimConfig => ({
  maps: { n: [], v: [], o: [], i: [] },
  timeoutlen: 1000,
  clipboard: false,
});

const NAMED: Record<string, string> = {
  esc: "Escape",
  cr: "Enter",
  enter: "Enter",
  return: "Enter",
  space: " ",
  bs: "Backspace",
  tab: "Tab",
  del: "Delete",
  lt: "<",
  bar: "|",
  bslash: "\\",
};

const MAP_COMMANDS: Record<string, { modes: MapMode[]; remap: boolean }> = {};
for (const [prefix, modes] of [
  ["", ["n", "v", "o"]],
  ["n", ["n"]],
  ["v", ["v"]],
  ["x", ["v"]],
  ["o", ["o"]],
  ["i", ["i"]],
] as [string, MapMode[]][]) {
  MAP_COMMANDS[`${prefix}map`] = { modes, remap: true };
  MAP_COMMANDS[`${prefix}noremap`] = { modes, remap: false };
  MAP_COMMANDS[prefix === "" ? "no" : `${prefix}no`] = { modes, remap: false };
}

const UNMAP_COMMANDS: Record<string, MapMode[]> = {
  unmap: ["n", "v", "o"],
  nunmap: ["n"],
  vunmap: ["v"],
  xunmap: ["v"],
  ounmap: ["o"],
  iunmap: ["i"],
};

// Arguments Vim's mappings take that change nothing here.
const MAP_ARGUMENTS = /^<(silent|nowait|buffer|unique|special)>\s*/i;

// "<leader>w", "jk", "<C-d>zz" as keys; null when a `<name>` is not one this plugin knows.
export function parseKeys(text: string, leader: string): KeyPress[] | null {
  const keys: KeyPress[] = [];
  for (const part of text.match(/<[^<>\s]+>|[\s\S]/gu) ?? []) {
    if (part.length === 1 || !part.startsWith("<")) {
      keys.push({ key: part });
      continue;
    }
    const name = part.slice(1, -1).toLowerCase();
    const ctrl = /^c-(.)$/.exec(name);
    if (name === "leader") keys.push(...Array.from(leader, (key) => ({ key })));
    else if (ctrl) keys.push({ key: ctrl[1]!, ctrl: true });
    else if (NAMED[name]) keys.push({ key: NAMED[name] });
    else return null;
  }
  return keys;
}

const sameKeys = (a: KeyPress[], b: KeyPress[]) =>
  a.length === b.length && a.every((k, i) => k.key === b[i]!.key && !k.ctrl === !b[i]!.ctrl);

export function startsWithKeys(keys: KeyPress[], prefix: KeyPress[]): boolean {
  return keys.length >= prefix.length && sameKeys(keys.slice(0, prefix.length), prefix);
}

export { sameKeys };

function unquote(value: string): string {
  const text = value.trim();
  const quoted = /^(["'])(.*)\1$/.exec(text);
  if (!quoted) return text;
  return quoted[1] === '"' ? quoted[2]!.replace(/\\(.)/g, "$1") : quoted[2]!;
}

// The part of a vimrc this plugin reads: mappings, `let mapleader` and a few options. Every
// other line is skipped and reported, so a vimrc written for Vim can be pasted as it is.
export function parseVimrc(source: string): { config: VimConfig; skipped: Skipped[] } {
  const config = emptyConfig();
  const skipped: Skipped[] = [];
  let leader = "\\";
  source.split(/\r?\n/).forEach((raw, index) => {
    const text = raw.trim().replace(/^:/, "");
    if (text === "" || text.startsWith('"')) return;
    const skip = (reason: string) => void skipped.push({ line: index + 1, text, reason });
    const [, command = "", rest = ""] = /^(\S+)\s*(.*)$/.exec(text) ?? [];

    if (command === "let") {
      const leaderValue = /^(?:g:)?mapleader\s*=\s*(.+)$/.exec(rest);
      if (!leaderValue) return skip("Only mapleader can be set with let");
      leader = unquote(leaderValue[1]!)
        .replace(/^<space>$/i, " ")
        .replace(/^\\<space>$/i, " ");
      return;
    }
    if (command === "set" || command === "se") {
      for (const option of rest.split(/\s+/).filter(Boolean)) {
        const [name, value] = option.split("=") as [string, string | undefined];
        if (name === "clipboard" && value !== undefined) {
          config.clipboard = /unnamed/.test(value);
        } else if ((name === "timeoutlen" || name === "tm") && /^\d+$/.test(value ?? "")) {
          config.timeoutlen = Number(value);
        } else skip(`Unknown option: ${name}`);
      }
      return;
    }
    const map = MAP_COMMANDS[command];
    if (map) {
      let body = rest;
      while (MAP_ARGUMENTS.test(body)) body = body.replace(MAP_ARGUMENTS, "");
      if (/^<expr>/i.test(body)) return skip("Expression mappings need Vim script");
      const [, from = "", to = ""] = /^(\S+)\s+(.+)$/.exec(body) ?? [];
      const lhs = parseKeys(from, leader);
      const rhs = parseKeys(to, leader);
      if (!lhs || !rhs || lhs.length === 0) return skip("A key here is not one Lydie knows");
      for (const mode of map.modes) {
        if (mode === "i" && lhs.some((key) => key.ctrl || !isChar(key.key))) {
          skip("Insert-mode mappings start from typed characters");
          continue;
        }
        config.maps[mode] = config.maps[mode].filter((each) => !sameKeys(each.lhs, lhs));
        config.maps[mode].push({ lhs, rhs, remap: map.remap });
      }
      return;
    }
    const unmap = UNMAP_COMMANDS[command];
    if (unmap) {
      const lhs = parseKeys(rest.trim(), leader);
      if (!lhs) return skip("A key here is not one Lydie knows");
      for (const mode of unmap) {
        config.maps[mode] = config.maps[mode].filter((each) => !sameKeys(each.lhs, lhs));
      }
      return;
    }
    skip("Not something Lydie's Vim reads");
  });
  return { config, skipped };
}
