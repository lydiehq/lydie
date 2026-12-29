import { join } from "node:path";

import { record } from "@lydie/contract/screens";
import type { OpenHarness, Script } from "@lydie/contract/screens";

import {
  capturesScripts,
  deleteAccountScripts,
  readCaptures,
  readDeleteAccount,
  readSignIn,
  readWorkspaces,
  signInScripts,
  workspacesScripts,
} from "./account-scripts.ts";
import { collectionScripts } from "./collection-scripts.ts";
import { contracts } from "./contracts.ts";
import { openHarness } from "./harness.ts";
import { homeScripts, readHome } from "./home-scripts.ts";
import {
  editPropertyScripts,
  pageHeadScripts,
  pagePropertiesScripts,
  readEditProperty,
  readPageHead,
  readPageProperties,
} from "./page-head-scripts.ts";
import {
  movePageScripts,
  pageMenuScripts,
  readMovePage,
  readPageMenu,
  readSearch,
  readTrash,
  searchScripts,
  trashScripts,
} from "./page-scripts.ts";
import { commentsScripts, inboxScripts, readComments, readInbox } from "./people-scripts.ts";
import { listMenuScripts, readRowActions, rowActionsScripts } from "./row-scripts.ts";
import {
  collectionViewsScripts,
  moveCardScripts,
  readCollectionViews,
  readMoveCard,
  readViewOptions,
  viewOptionsScripts,
} from "./sheet-scripts.ts";
import { unlike } from "./written.ts";
import type { WrittenScript } from "./written.ts";

export const RECORDINGS = join(
  import.meta.dir,
  "../../packages/contract/generated/screens/recordings",
);

const readers: Record<string, (state: never) => string[]> = {
  collectionViews: readCollectionViews,
  viewOptions: readViewOptions,
  moveCard: readMoveCard,
  home: readHome,
  pageMenu: readPageMenu,
  rowActions: readRowActions,
  pageHead: readPageHead,
  pageProperties: readPageProperties,
  editProperty: readEditProperty,
  movePage: readMovePage,
  trash: readTrash,
  search: readSearch,
  inbox: readInbox,
  comments: readComments,
  workspaces: readWorkspaces,
  signIn: readSignIn,
  deleteAccount: readDeleteAccount,
  captures: readCaptures,
};

export const scripts: readonly (Script | WrittenScript)[] = [
  ...collectionScripts,
  ...collectionViewsScripts,
  ...viewOptionsScripts,
  ...moveCardScripts,
  ...homeScripts,
  ...pageMenuScripts,
  ...rowActionsScripts,
  ...listMenuScripts,
  ...pageHeadScripts,
  ...pagePropertiesScripts,
  ...editPropertyScripts,
  ...movePageScripts,
  ...trashScripts,
  ...searchScripts,
  ...inboxScripts,
  ...commentsScripts,
  ...workspacesScripts,
  ...signInScripts,
  ...deleteAccountScripts,
  ...capturesScripts,
];

export const recordingFile = ({ screen, name }: Pick<Script, "screen" | "name">) =>
  join(RECORDINGS, `${screen}-${name}.json`);

const contractOf = ({ screen }: Pick<Script, "screen">) =>
  contracts.find(({ name }) => name === screen)!;

// With every action as the contract has it in full, whatever the script left out, and without what is
// written of it by hand.
function inFull(script: Script | WrittenScript): Script {
  const { action } = contractOf(script);
  const { written: _, names: __, read: ___, ...rest } = script as WrittenScript;
  return {
    ...rest,
    steps: script.steps.map((step) =>
      step.do === "dispatch" ? { ...step, action: action.parse(step.action) } : step,
    ),
  };
}

// No list says the same thing's id over and over: what a repeated entry refers to has a short key
// (README.md, "What crosses the boundary").
const MOST = 4;
export function saidOften(state: unknown): string[] {
  const counts = new Map<string, number>();
  for (const [id] of JSON.stringify(state).matchAll(/[0-9a-f]{8}-[0-9a-f-]{27}/g))
    counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts].filter(([, count]) => count > MOST).map(([id, count]) => `${id} ×${count}`);
}

// An entry of a list is known by its id: to the patches, and to a native list, which may end the app over a second one.
export function listedTwice(state: unknown, path: string[] = []): string[] {
  if (typeof state !== "object" || state === null) return [];
  if (!Array.isArray(state))
    return Object.entries(state).flatMap(([key, each]) => listedTwice(each, [...path, key]));
  const ids = state.map((each: { id?: unknown } | null) => each?.id);
  const again = ids.filter((id, at) => typeof id === "string" && ids.indexOf(id) !== at);
  return [
    ...again.map((id) => `${path.join("/")}: ${String(id)}`),
    ...state.flatMap((each, at) => listedTwice(each, [...path, String(ids[at] ?? at)])),
  ];
}

// What is typed to prove who someone is goes in and is never said again.
const SECRETS = ["password", "code"];
function secretsSaid(steps: Script["steps"], said: unknown): string[] {
  const text = JSON.stringify(said);
  return steps.flatMap((step) => {
    if (step.do !== "dispatch") return [];
    const action = step.action as Record<string, unknown>;
    return SECRETS.filter((name) => {
      const value = action[name];
      return typeof value === "string" && value.trim() !== "" && text.includes(value.trim());
    });
  });
}

export async function recordOne(
  script: Script | WrittenScript,
): Promise<{ text: string; wrong: string[] }> {
  const { state, effect, version } = contractOf(script);
  const states: unknown[] = [];
  // A recording has the State once all is quiet; an app draws those on the way there too.
  const twice = new Set<string>();
  const watched: OpenHarness = async (each) => {
    const harness = await openHarness(each);
    harness.screen.subscribe(() => {
      for (const found of listedTwice(harness.screen.state)) twice.add(found);
    });
    return harness;
  };
  const recording = await record(inFull(script), version, watched, (now) => states.push(now));
  const effects = [recording.start, ...recording.steps.map(({ expect }) => expect)].map(
    (each) => each.effects,
  );
  for (const each of states) state.parse(each);
  for (const each of effects.flat()) effect.parse(each);
  const often = new Set(states.flatMap(saidOften));
  return {
    text: `${JSON.stringify(recording, null, 1)}\n`,
    wrong: [
      ...("written" in script
        ? unlike(
            script,
            states.map((each, i) => ({ state: each, effects: effects[i]! })),
            script.read ?? readers[script.screen]!,
          )
        : []),
      ...secretsSaid(script.steps, [states, effects]).map(
        (name) => `${script.screen} says the ${name} that was typed`,
      ),
      ...[...often].map((id) => `${script.screen} says an id over and over: ${id}`),
      ...[...twice].map((where) => `${script.screen} lists an id twice at ${where}`),
    ],
  };
}

export async function generateRecordings(): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const wrong: string[] = [];
  for (const script of scripts) {
    const recorded = await recordOne(script);
    files.set(recordingFile(script), recorded.text);
    wrong.push(...recorded.wrong.map((each) => `${script.screen} ${script.name}, ${each}`));
  }
  if (wrong.length > 0) throw new Error(`Not as the scripts say:\n${wrong.join("\n")}`);
  return files;
}
