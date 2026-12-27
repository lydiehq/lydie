// Bugs a driver could have, each planted in turn to see that random play finds it. One it misses says what
// the rules do not look at, or the player seldom does.
//
//   bun scripts/screens/fuzz/mutants.ts [part of a name]
import { join } from "node:path";

type Mutant = { file: string; screen: string; find: string; replace: string; recording?: string };

export const mutants: Record<string, Mutant> = {
  "patches: what is new in a list is left out": {
    file: "patch.ts",
    screen: "home",
    find: "added: is.filter((entry) => !byId.has(entry.id)),",
    replace: "added: [],",
  },
  "state: it stays what it was at first": {
    file: "screen.ts",
    screen: "trash",
    find: "if (stale || state === null) {",
    replace: "if (state === null) {",
  },
  "questions: an answer counts each time it is given": {
    file: "pages/questions.ts",
    screen: "trash",
    find: "open.delete(ask);",
    replace: "",
  },
  "tree: goes on following what it read": {
    file: "pages/tree.ts",
    screen: "movePage",
    find: "following.get(query)?.();",
    replace: "",
  },
  "values: a refused value goes on showing": {
    file: "page-head/page.ts",
    screen: "pageProperties",
    find: "if (ahead.get(property.id) === own) ahead.delete(property.id);",
    replace: "",
  },
  "collection: a refused tick goes on showing": {
    file: "collection/body.ts",
    screen: "collection",
    find: "if (ahead.get(key) === tick) ahead.delete(key);",
    replace: "",
  },
  "collection: every cell says its column's id": {
    file: "collection/list-body.ts",
    screen: "collection",
    find: "id: keys(property.id),",
    replace: "id: property.id,",
  },
  "comments: a field stays busy": {
    file: "comments/screen.ts",
    screen: "comments",
    find: "sending.delete(key);",
    replace: "",
  },
  "comments: a second tap on Resolve reopens": {
    file: "comments/screen.ts",
    screen: "comments",
    find: "return showsResolved || isAsked ? [...open, ...resolved] : open;",
    replace: "return [...open, ...resolved];",
  },
  "trash: stays busy": {
    file: "trash/screen.ts",
    screen: "trash",
    find: "          busy = false;",
    replace: "",
  },
  "trash: a failure is swallowed": {
    file: "trash/screen.ts",
    screen: "trash",
    find: "        .catch(fail)",
    replace: "        .catch(() => {})",
  },
  "trash: State has what its schema does not": {
    file: "trash/screen.ts",
    screen: "trash",
    find: "          busy,",
    replace: "          busy,\n          asked,",
  },
  "sign-in: the code comes back out": {
    file: "account/sign-in.ts",
    screen: "signIn",
    find: "const { code } = action;",
    replace:
      "const { code } = action;\n            error = `${code} is being checked`;\n            changed();",
  },
  "inbox: says it is empty when it cannot be read": {
    file: "inbox/news.ts",
    screen: "inbox",
    find: "if (error) {",
    replace: "if (false as boolean) {",
  },
  "page menu: does what it does not offer": {
    file: "page-menu/screen.ts",
    screen: "pageMenu",
    find: "if (!may(action)) return;",
    replace: "",
  },
  "search: opens a page it did not find": {
    file: "search/screen.ts",
    screen: "search",
    find: "found?.pages.some((page) => page.id === id) ?? false",
    replace: 'id !== ""',
  },
  "view options: goes on saving": {
    file: "collection-sheets/options.ts",
    screen: "viewOptions",
    find: "                saving = false;",
    replace: "",
  },
  "delete account: stays pending": {
    file: "account/delete.ts",
    screen: "deleteAccount",
    find: "            pending = false;",
    replace: "",
  },
  "captures: a refused switch stays as it was put": {
    file: "captures/screen.ts",
    screen: "captures",
    find: "titles = before;",
    replace: "",
  },
  "move: two at a time": {
    file: "move-page/screen.ts",
    screen: "movePage",
    find: "if (moving) return;",
    replace: "",
    // Takes a question, a yes and a slow server in a row, which chance seldom gives.
    recording: "slow",
  },
};

// What random play finds on a screen, as it is or with a bug in it.
function played(screen: string, bug?: string) {
  const child = Bun.spawnSync(
    [
      "bun",
      ...(bug === undefined ? [] : ["--preload", join(import.meta.dir, "plant.ts")]),
      join(import.meta.dir, "index.ts"),
      screen,
      "--runs",
      "60",
      "--first",
    ],
    { env: { ...process.env, PLANT: bug } },
  );
  const text = child.stdout.toString() + child.stderr.toString();
  const line = text.split("\n").find((each) => each.startsWith(`${screen} (`)) ?? "";
  return { rule: /\): ([a-z ]+): /.exec(line)?.[1], clean: child.exitCode === 0, text };
}

if (import.meta.main) {
  const wanted = process.argv[2] ?? "";
  const chosen = Object.entries(mutants).filter(([name]) => name.includes(wanted));
  // Without a bug there is nothing to find, or finding one says nothing.
  for (const screen of new Set(chosen.map(([, mutant]) => mutant.screen))) {
    const { clean, text } = played(screen);
    if (clean) continue;
    console.log(`${screen} is not clean as it is:\n${text.slice(0, 900)}`);
    process.exit(1);
  }
  let missed = 0;
  for (const [name, { screen, recording }] of chosen) {
    if (recording !== undefined) {
      console.log(`left to the recording “${recording}”: ${name}`);
      continue;
    }
    const { rule, text } = played(screen, name);
    if (rule === undefined) missed++;
    console.log(rule ? `found  ${name} (${rule})` : `MISSED ${name}\n${text.slice(-400)}`);
  }
  console.log(
    missed === 0
      ? `\nEach of ${chosen.filter(([, each]) => each.recording === undefined).length} was found`
      : `\n${missed} were missed`,
  );
  process.exit(missed === 0 ? 0 : 1);
}
