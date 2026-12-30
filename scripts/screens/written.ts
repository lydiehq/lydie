// Scripts whose expectations are written by hand, before there is a driver to record: what a screen
// reads as after each step, and what it asks of the shell.
import type { Script, SeedStep, Step } from "@lydie/contract/screens";

export type Written = {
  // As someone reads the screen, line by line. Left out: as before the step.
  shows?: string[];
  // What it asks for, in order. Left out: nothing.
  asks?: string[];
};
export type WrittenScript = Script & {
  written: Written[];
  names: Record<string, string>;
  // Where it is about something the screen's own reader leaves out.
  read?: (state: never) => string[];
};

export const WORKSPACE = "00000000-0000-7000-8000-000000000001";

const uuid = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
// The pages a script makes itself, in order.
export const made = (n: number) => `00000000-0000-7000-a000-${n.toString(16).padStart(12, "0")}`;

export const run = (operation: string, input: unknown, repeat?: number): SeedStep => ({
  operation,
  input,
  ...(repeat ? { repeat } : {}),
});
export const change = (operation: string, input: unknown): Step => ({
  do: "change",
  operation,
  input,
});

// Ids that say which page they are of, for scripts and for reading effects.
export function pageIds<K extends string>(...titles: K[]): Record<K, string> {
  return Object.fromEntries(titles.map((title, i) => [title, uuid(0x100 + i)])) as Record<
    K,
    string
  >;
}

export const page = (id: string, title: string, parentId: string | null = null, more = {}) =>
  run("doc.create", { workspaceId: WORKSPACE, id, title, parentId, ...more });

// Rows as sync brings them, which no operation writes.
export const sync = (table: string, id: string, set: object) => run("sync", { table, id, set });

export const teamspace = (id: string, name: string, isDefault = false) =>
  sync("teamspaces", id, {
    workspace_id: WORKSPACE,
    name,
    visibility: "open",
    is_default: isDefault ? 1 : 0,
    created_at: "2027-01-01",
    updated_at: "2027-01-01",
  });
export const member = (teamspaceId: string, userId: string) =>
  sync("teamspace_members", `${teamspaceId}-${userId}`, {
    workspace_id: WORKSPACE,
    teamspace_id: teamspaceId,
    user_id: userId,
    role: "member",
    created_at: "2027-01-01",
  });
// Where a page is and what this person may do with it.
export const lives = (
  id: string,
  { teamspace: of = null, owner = null }: { teamspace?: string | null; owner?: string | null },
  level: "view" | "comment" | "edit" | "full" = "full",
): SeedStep[] => [
  sync("documents", id, { teamspace_id: of, private_owner_id: owner, scope_id: `scope-${id}` }),
  sync("access_scope_members", `scope-${id}`, {
    workspace_id: WORKSPACE,
    scope_id: `scope-${id}`,
    level,
  }),
];
export const asChange = ({ operation, input }: SeedStep): Step => change(operation, input);

type Line = [Step, string[]?, string[]?];
type Rest = Pick<Script, "seed" | "context"> &
  Partial<Pick<Script, "before" | "kept" | "server" | "open">> & {
    names?: Record<string, string>;
    read?: (state: never) => string[];
    start: string[];
    steps: Line[];
  };

export function writtenScript(
  screen: string,
  name: string,
  about: string,
  { start, steps, names = {}, open = "", ...rest }: Rest,
): WrittenScript {
  return {
    name,
    about,
    screen,
    open,
    ...rest,
    steps: steps.map(([step]) => step),
    names: { ...names, [made(1)]: "new page 1", [made(2)]: "new page 2", [made(3)]: "new page 3" },
    written: [
      { shows: start },
      ...steps.map(([, shows, asks]) => ({
        ...(shows ? { shows } : {}),
        ...(asks ? { asks } : {}),
      })),
    ],
  };
}

const flip = (ids: Record<string, string>) =>
  Object.fromEntries(Object.entries(ids).map(([title, id]) => [id, title]));
export const namesOf = (...ids: Record<string, string>[]) => Object.assign({}, ...ids.map(flip));

// What a script says wrongly of what was recorded; empty when the two agree.
export function unlike(
  script: WrittenScript,
  moments: { state: unknown; effects: unknown[] }[],
  read: (state: never) => string[],
): string[] {
  let shown: string[] = [];
  return script.written.flatMap(({ shows, asks = [] }, i) => {
    shown = shows ?? shown;
    const at = i === 0 ? "start" : `step ${i} ${JSON.stringify(script.steps[i - 1])}`;
    const got = read(moments[i]!.state as never);
    const asked = moments[i]!.effects.map((effect) => readEffect(effect, script.names));
    return [
      ...(JSON.stringify(got) === JSON.stringify(shown)
        ? []
        : [`${at}\n  shows   ${JSON.stringify(got)}\n  written ${JSON.stringify(shown)}`]),
      ...(JSON.stringify(asked) === JSON.stringify(asks)
        ? []
        : [`${at}\n  asks    ${JSON.stringify(asked)}\n  written ${JSON.stringify(asks)}`]),
    ];
  });
}

// "toast error Could not move the page: The disk is full", "toast success Moved to Trip [Undo 1]"
function readEffect(effect: unknown, names: Record<string, string>): string {
  const { type, detail, durationMs, key, undo, ...rest } = effect as {
    type: string;
    detail?: string | null;
    durationMs?: number;
    key?: string;
    undo?: string | { step: string; label: string } | null;
    style?: string;
  };
  const isTimed = type === "toast" || typeof undo === "string";
  if (isTimed && durationMs !== (undo || rest.style === "error" ? 6000 : 4000))
    return `${type} for ${durationMs} ms`;
  if (isTimed && !key) return `${type} without a key`;
  const back = typeof undo === "string" ? ` ${undo}` : undo ? ` [${undo.label} ${undo.step}]` : "";
  const words = Object.entries(rest as Record<string, unknown>).flatMap(([name, value]) => {
    if (value === null || value === false || name === "ask") return [];
    if (value === true) return [name];
    return [names[String(value)] ?? String(value)];
  });
  return `${[type, ...words].join(" ")}${back}${detail ? `: ${detail}` : ""}`;
}
