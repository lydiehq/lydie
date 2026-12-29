// Which UI does what of each screen: every Action a person can take in it, every Effect it carries out.
// Read from the code, so it says what is there and not what someone meant to write down.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { contracts } from "./contracts.ts";
import { uis } from "./uis.ts";
import type { Ui } from "./uis.ts";

const CLIENT = join(import.meta.dir, "../..");

const FILES = { ts: /(?<!\.test)\.tsx?$/, swift: /\.swift$/, kotlin: /\.kt$/ };

function sources(path: string, ui: Ui): string[] {
  const at = join(CLIENT, path);
  if (!existsSync(at)) return [];
  if (statSync(at).isFile()) return [readFileSync(at, "utf8")];
  return readdirSync(at, { recursive: true, encoding: "utf8" })
    .filter((name) => FILES[ui.language].test(name))
    .filter((name) => !name.includes("node_modules"))
    .map((name) => readFileSync(join(at, name), "utf8"));
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const small = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
const all = (text: string, pattern: RegExp) =>
  [...text.matchAll(pattern)].map((match) => match[1]!);

// The code between the braces that open at `from`.
function block(text: string, from: number): string {
  let depth = 0;
  for (let i = text.indexOf("{", from); i < text.length; i++) {
    if (text[i] === "{") depth++;
    if (text[i] === "}" && --depth === 0) return text.slice(from, i);
  }
  return text.slice(from);
}

type Does = "does" | "passes over";

const languages = {
  ts: {
    // A UI has a screen when it opens its driver, itself or through @lydie/host.
    has: (text: string, screen: string) =>
      new RegExp(`\\b(${screen}Screen|open${capital(screen)})\\(`).test(text),
    actions: (text: string) => all(text, /\btype: "(\w+)"/g),
    effects: (text: string) =>
      [...text.matchAll(/switch \(effect\.type\)/g)].flatMap((found) =>
        [...block(text, found.index).matchAll(/case "(\w+)":(\s*return;)?/g)].map(
          ([, name, passes]) => [name!, passes ? "passes over" : "does"] as const,
        ),
      ),
    // The switch ends in a call that takes `never`: the compiler knows of a case that is missing.
    isExhaustive: (text: string) => /default:\s*(return )?unhandled\(effect(\.type)?\)/.test(text),
  },
  swift: {
    has: (text: string, screen: string) => new RegExp(`\\b${capital(screen)}State\\b`).test(text),
    actions: (text: string) => [
      ...all(text, /\bdispatch\(\s*\.(\w+)/g),
      ...all(text, /\.(\w+)\(\.init\(/g),
    ],
    effects: (text: string) =>
      [...text.matchAll(/switch effect\b/g)].flatMap((found) =>
        [...block(text, found.index).matchAll(/case ([^:]+):\s*(break)?/g)].flatMap(
          ([, cases, passes]) =>
            all(cases!, /\.(\w+)/g).map((name) => [name, passes ? "passes over" : "does"] as const),
        ),
      ),
    // Swift takes no other switch, unless it has a default.
    isExhaustive: (text: string) =>
      [...text.matchAll(/switch effect\b/g)].some(
        (found) => !/\bdefault:/.test(block(text, found.index)),
      ),
  },
  kotlin: {
    has: (text: string, screen: string) => new RegExp(`\\b${capital(screen)}State\\b`).test(text),
    // Made and sent, not only named: `dispatch(HomeAction.OpenPage(…))`.
    actions: (text: string) =>
      all(text, /\bdispatch\(\s*\w+Action\.(\w+)/g).map((name) => small(name)),
    effects: (text: string) =>
      [...text.matchAll(/when \(effect\)/g)].flatMap((found) =>
        [
          ...block(text, found.index).matchAll(
            /^\s*((?:is )?\w+Effect\.\w+(?:, .*?)?) ->\s*(Unit\b)?/gm,
          ),
        ].flatMap(([, cases, passes]) =>
          all(cases!, /Effect\.(\w+)/g).map(
            (name) => [small(name), passes ? "passes over" : "does"] as const,
          ),
        ),
      ),
    // Kotlin takes no other `when` over a sealed type, unless it has an else.
    isExhaustive: (text: string) =>
      [...text.matchAll(/when \(effect\)/g)].some(
        (found) => !/\belse ->/.test(block(text, found.index)),
      ),
  },
} satisfies Record<
  Ui["language"],
  {
    has(text: string, screen: string): boolean;
    actions(text: string): string[];
    effects(text: string): (readonly [string, Does])[];
    isExhaustive(text: string): boolean;
  }
>;

type Cell = Does | "missing" | { why: string } | { screen: string };
type Screen = {
  name: string;
  version: number;
  rows: { sort: "Action" | "Effect"; name: string; cells: (Cell | null)[] }[];
  has: boolean[];
};

const casesOf = (schema: unknown): string[] =>
  (schema as { options: { shape: { type: { value: string } } }[] }).options.map(
    (option) => option.shape.type.value,
  );

export function readLedger(): { screens: Screen[]; problems: string[] } {
  const problems: string[] = [];
  const roots = uis.map((ui) => sources(ui.root, ui));
  const screens = contracts.map(({ name: screen, version, action, effect }): Screen => {
    const found = uis.map((ui, i) => {
      const { has, actions, effects, isExhaustive } = languages[ui.language];
      const opens = roots[i]!.some((text) => has(text, screen));
      const files = ui.screens[screen];
      if (opens !== Boolean(files))
        problems.push(
          opens
            ? `${ui.name} opens the screen ${screen}, but uis.ts does not say where it is drawn`
            : `uis.ts says where ${ui.name} draws the screen ${screen}, but nothing opens its driver`,
        );
      if (!opens || !files) return null;
      const texts = files.flatMap((file) => sources(file, ui));
      if (!texts.some(isExhaustive))
        problems.push(
          `${ui.name}, ${screen}: no switch over its Effects that the compiler holds complete`,
        );
      return {
        actions: new Set(texts.flatMap(actions)),
        effects: new Map(texts.flatMap(effects)),
        except: ui.except?.[screen] ?? {},
        elsewhere: ui.elsewhere?.[screen] ?? {},
      };
    });
    const [actionNames, effectNames] = [casesOf(action), casesOf(effect)];
    const cell = (does: Does | undefined, i: number, sort: string, name: string): Cell => {
      const why = found[i]!.except[name];
      const other = found[i]!.elsewhere[name];
      if (other !== undefined) {
        if (does || !uis[i]!.screens[other])
          problems.push(`${uis[i]!.name}, ${screen}: ${name} is not what ${other} does instead`);
        return { screen: other };
      }
      // An Action and an Effect can share a name, and the exception be only the one's.
      if (does && why && !(actionNames.includes(name) && effectNames.includes(name)))
        problems.push(`${uis[i]!.name}, ${screen}: ${name} is there now, so its exception can go`);
      if (does) return does;
      if (why) return { why };
      problems.push(
        `${uis[i]!.name}, ${screen}: ${sort} ${name} is not there, and nothing says why`,
      );
      return "missing";
    };
    return {
      name: screen,
      version,
      has: found.map(Boolean),
      rows: [
        ...casesOf(action).map((name) => ({
          sort: "Action" as const,
          name,
          cells: found.map((ui, i) =>
            ui ? cell(ui.actions.has(name) ? "does" : undefined, i, "Action", name) : null,
          ),
        })),
        ...casesOf(effect).map((name) => ({
          sort: "Effect" as const,
          name,
          cells: found.map((ui, i) => (ui ? cell(ui.effects.get(name), i, "Effect", name) : null)),
        })),
      ],
    };
  });
  return { screens, problems };
}

const row = (cells: string[]) => `| ${cells.join(" | ")} |`;

export function ledgerText({ screens }: { screens: readonly Screen[] }): string {
  const reasons: string[] = [];
  const said = (cell: Cell | null): string => {
    if (cell === null) return "";
    if (cell === "does") return "✓";
    if (cell === "passes over") return "passes over";
    if (cell === "missing") return "**missing**";
    if ("screen" in cell) return `in ${cell.screen}`;
    let at = reasons.indexOf(cell.why);
    if (at < 0) at = reasons.push(cell.why) - 1;
    return `no (${at + 1})`;
  };
  const heads = uis.map(({ name }) => name);
  const count = (screen: Screen, i: number) => {
    if (!screen.has[i]) return "–";
    const done = screen.rows.filter(
      ({ cells }) => cells[i] === "does" || (typeof cells[i] === "object" && "screen" in cells[i]!),
    ).length;
    return done === screen.rows.length ? "all" : `${done} of ${screen.rows.length}`;
  };
  const tables = screens.flatMap((screen) => [
    `## ${screen.name} (version ${screen.version})`,
    "",
    row(["", "", ...heads]),
    row(["---", "---", ...heads.map(() => "---")]),
    ...screen.rows.map(({ sort, name, cells }) => row([sort, `\`${name}\``, ...cells.map(said)])),
    "",
  ]);
  return `${[
    "# Which app does what",
    "",
    "Generated by scripts/screens/ledger.ts from the contracts and the apps' code. Do not edit.",
    "",
    "✓: a person can do it there, or the app carries it out. Passes over: it is named and nothing is",
    "done. –: the app does not use the screen's driver.",
    "",
    row(["Screen", ...heads]),
    row(["---", ...heads.map(() => "---")]),
    ...screens.map((screen) => row([screen.name, ...uis.map((_, i) => count(screen, i))])),
    "",
    ...tables,
    "## Why not",
    "",
    ...reasons.map((why, i) => `${i + 1}. ${why}`),
  ].join("\n")}\n`;
}
