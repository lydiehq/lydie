// Argument parsing, help, exit codes, output streams and workspace errors of `lydie`.
import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { runnableOperations } from "@lydie/bridge-fs";
import { toCliCommands } from "@lydie/contract";
import type { CliCommand } from "@lydie/contract";

import { format, inputFor, parseArgv, resolveVault, runCli } from "./cli.ts";
import type { CliIo } from "./cli.ts";

const commands = toCliCommands(runnableOperations());
const WS = "11111111-1111-4111-8111-111111111111";
const MISSING_ID = "00000000-0000-4000-8000-000000000000";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lydie-cli-args-")));
  dirs.push(dir);
  return dir;
}

function setup() {
  const base = tempDir();
  const vault = join(base, "vault");
  mkdirSync(join(vault, "Notes"), { recursive: true });
  writeFileSync(join(vault, "Notes/Idea.md"), "An idea.\n");
  return { base, vault, db: join(base, "db.sqlite") };
}

async function run(args: string[], io: Partial<CliIo> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(args, {
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    stdin: async () => "",
    env: {},
    ...io,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

function inVault(
  args: string[],
  env: { base: string; vault: string; db: string },
  io: Partial<CliIo> = {},
) {
  return run([...args, "--vault", env.vault, "--db", env.db], { cwd: env.base, ...io });
}

function command(...words: string[]): CliCommand {
  const c = commands.find((c) => c.command.join(" ") === words.join(" "));
  if (!c) throw new Error(`no command ${words.join(" ")}`);
  return c;
}

const noStdin: CliIo = { stdout: () => {}, stderr: () => {} };

describe("help", () => {
  test("lydie with no arguments prints help and exits 1; --help and help exit 0", async () => {
    const bare = await run([]);
    expect(bare.code).toBe(1);
    expect(bare.out).toStartWith("Usage: lydie <command>");
    expect(bare.err).toBe("");
    for (const args of [["--help"], ["-h"], ["help"]]) {
      const r = await run(args);
      expect(r.code).toBe(0);
      expect(r.out).toBe(bare.out);
    }
  });

  test("the overview lists every command with its summary and mcp", async () => {
    const { out } = await run(["--help"]);
    for (const c of commands) {
      const line = out.split("\n").find((l) => l.trim().startsWith(`${c.command.join(" ")} `));
      expect(line).toBeDefined();
      expect(line).toContain(c.summary);
    }
    expect(out).toContain("mcp [--stdio] [--port <n>]");
    // workspaceId is optional on the command line; other positionals are required.
    expect(out).toContain("doc tree [workspaceId]");
    expect(out).toContain("doc rename <id> <title>");
  });

  test("every command has help generated from the contract", async () => {
    for (const c of commands) {
      const r = await run([...c.command, "--help"]);
      expect(r.code).toBe(0);
      expect(r.err).toBe("");
      expect(r.out).toStartWith(`Usage: lydie ${c.command.join(" ")}`);
      expect(r.out).toContain(c.summary);
      for (const f of c.flags) expect(r.out).toContain(`--${f.name}`);
      expect(r.out.includes("This operation is destructive.")).toBe(c.destructive);
    }
  });

  test("command help shows flag types, nullability and requiredness", async () => {
    const { out } = await run(["doc", "mv", "--help"]);
    expect(out).toContain("--after-id <string>");
    const move = await run(["thread", "move", "-h"]);
    expect(move.out).toContain("--anchor <json|null>");
    expect(move.out).toContain("required");
    const get = await run(["doc", "get", "--help"]);
    // Boolean flags take no value.
    expect(get.out).toMatch(/--include-body(\s|$)/);
    expect(get.out).not.toContain("--include-body <");
  });

  test("mcp --help and --version", async () => {
    const mcp = await run(["mcp", "--help"]);
    expect(mcp.code).toBe(0);
    expect(mcp.out).toStartWith("Usage: lydie mcp");
    const app = join(import.meta.dir, "../../../apps/desktop/package.json");
    const { version } = JSON.parse(readFileSync(app, "utf8")) as { version: string };
    expect(await run(["--version"])).toEqual({ code: 0, out: `lydie ${version}`, err: "" });
  });

  test("help needs no vault", async () => {
    const r = await run(["doc", "tree", "--help"], { cwd: tempDir() });
    expect(r.code).toBe(0);
  });
});

describe("help for groups and arguments", () => {
  test("a command prefix with --help lists the commands under it", async () => {
    const r = await run(["doc", "--help"]);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toStartWith("Commands under lydie doc:");
    for (const c of commands.filter((c) => c.command[0] === "doc")) {
      expect(r.out).toContain(`  ${c.command.join(" ")} `);
    }
    expect(r.out).not.toContain("trash ls");
    const db = await run(["db", "prop", "-h"]);
    expect(db.out).toContain("db prop add <databaseId> <name> <type>");
    expect(db.out).not.toContain("db view add");
    // Without --help a prefix is still an unknown command, pointing at its help.
    const bare = await run(["doc"]);
    expect(bare.code).toBe(1);
    expect(bare.err).toBe('Unknown command "lydie doc". Run lydie doc --help.');
    expect((await run(["nope", "--help"])).code).toBe(1);
  });

  test("optional positionals are in brackets", async () => {
    const { out } = await run(["--help"]);
    expect(out).toContain("doc create [title]");
    expect(out).toContain("db row add <databaseId> [title]");
    expect((await run(["doc", "create", "--help"])).out).toStartWith(
      "Usage: lydie doc create [title] [--flags]",
    );
  });

  test("a workspace that defaults to the vault's is not required", async () => {
    const { out } = await run(["doc", "create", "--help"]);
    const line = out.split("\n").find((l) => l.startsWith("  --workspace-id"))!;
    expect(line).toContain("default: the vault's workspace");
    expect(line).not.toContain("required");
    const tree = await run(["doc", "tree", "--help"]);
    expect(tree.out).toContain("  workspaceId");
    expect(tree.out).toContain("default: the vault's workspace");
  });

  test("command help describes positional arguments from the contract", async () => {
    for (const c of commands) {
      const { out } = await run([...c.command, "--help"]);
      if (!c.args.length) {
        expect(out).not.toContain("Arguments:");
        continue;
      }
      const section = out.split("Arguments:\n")[1]!.split("\n\n")[0]!.split("\n");
      expect(section.length).toBe(c.args.length);
      c.args.forEach((a, i) => {
        expect(section[i]).toStartWith(`  ${a.name}`);
        if (a.description) expect(section[i]).toContain(a.description);
      });
    }
    const mv = (await run(["doc", "mv", "--help"])).out;
    expect(mv).toContain("  parentId <string|null> (required)");
    expect(mv).toMatch(/ {2}id {2}\S.*\(required\)/);
  });
});

describe("parseArgv", () => {
  test("-- ends flags, -h is --help, a trailing flag is true", () => {
    const { words, flags } = parseArgv(["doc", "create", "--json", "--", "--title-like", "-h"]);
    expect(words).toEqual(["doc", "create", "--title-like", "-h"]);
    expect([...flags]).toEqual([["json", true]]);
    expect([...parseArgv(["-h", "--x"]).flags]).toEqual([
      ["help", true],
      ["x", true],
    ]);
  });

  test("a value may start with a single dash and contain =", () => {
    const { flags } = parseArgv(["--limit", "-1", "--markdown=a=b", "--md", "-"]);
    expect(flags.get("limit")).toBe("-1");
    expect(flags.get("markdown")).toBe("a=b");
    expect(flags.get("md")).toBe("-");
  });
});

describe("inputFor", () => {
  test("workspaceId defaults to the vault's when left out", async () => {
    const tree = command("doc", "tree");
    expect(await inputFor(tree, [], new Map(), WS, noStdin)).toEqual({ workspaceId: WS });
    const other = "22222222-2222-4222-8222-222222222222";
    expect(await inputFor(tree, [other], new Map(), WS, noStdin)).toEqual({ workspaceId: other });
    const search = command("search");
    expect(await inputFor(search, ["hello"], new Map(), WS, noStdin)).toEqual({
      workspaceId: WS,
      query: "hello",
    });
    // A required workspace flag (`doc create --workspace-id`) defaults too.
    expect(await inputFor(command("doc", "create"), ["T"], new Map(), WS, noStdin)).toEqual({
      title: "T",
      workspaceId: WS,
    });
  });

  test("too many positionals and unknown flags are errors", async () => {
    await expect(
      inputFor(command("doc", "get"), ["a", "b"], new Map(), WS, noStdin),
    ).rejects.toThrow('Too many arguments for "lydie doc get"');
    await expect(
      inputFor(command("doc", "get"), ["a"], new Map([["nope", "1"]]), WS, noStdin),
    ).rejects.toThrow('Unknown flag --nope for "lydie doc get"');
    // --no-x only negates boolean flags.
    await expect(
      inputFor(command("doc", "write"), ["a"], new Map([["no-markdown", "true"]]), WS, noStdin),
    ).rejects.toThrow("Unknown flag --no-markdown");
  });

  test("integers and numbers", async () => {
    const search = command("search");
    const limit = (raw: string) => inputFor(search, ["q"], new Map([["limit", raw]]), WS, noStdin);
    expect((await limit("5")).limit).toBe(5);
    expect((await limit("-1")).limit).toBe(-1);
    for (const bad of ["1.5", "abc", "", " ", "Infinity"]) {
      await expect(limit(bad)).rejects.toThrow("--limit must be an integer");
    }
    // A positional integer is coerced too.
    const mv = await inputFor(
      command("db", "option", "mv"),
      ["p", "o", "2"],
      new Map(),
      WS,
      noStdin,
    );
    expect(mv.index).toBe(2);
    await expect(
      inputFor(command("db", "option", "mv"), ["p", "o", "two"], new Map(), WS, noStdin),
    ).rejects.toThrow("--index must be an integer");
    await expect(inputFor(search, ["q"], new Map([["limit", true]]), WS, noStdin)).rejects.toThrow(
      "--limit needs a value",
    );
  });

  test("booleans", async () => {
    const get = command("doc", "get");
    const body = (name: string, raw: string | true) =>
      inputFor(get, ["x"], new Map([[name, raw]]), WS, noStdin);
    expect((await body("include-body", true)).includeBody).toBe(true);
    expect((await body("include-body", "true")).includeBody).toBe(true);
    expect((await body("include-body", "false")).includeBody).toBe(false);
    expect((await body("no-include-body", "true")).includeBody).toBe(false);
    await expect(body("no-include-body", "false")).rejects.toThrow(
      "--no-include-body takes no value",
    );
    await expect(body("include-body", "yes")).rejects.toThrow("--include-body is true or false");
  });

  test("JSON, null and stdin", async () => {
    const props = command("doc", "props");
    expect(await inputFor(props, ["x"], new Map([["set", '{"a":[1,true]}']]), WS, noStdin)).toEqual(
      { id: "x", set: { a: [1, true] } },
    );
    await expect(inputFor(props, ["x"], new Map([["set", "{a:1}"]]), WS, noStdin)).rejects.toThrow(
      "--set must be JSON",
    );
    const mv = command("doc", "mv");
    // Nullable positionals and flags accept null; others keep the literal.
    expect((await inputFor(mv, ["x", "null"], new Map(), WS, noStdin)).parentId).toBeNull();
    expect(
      (await inputFor(mv, ["x", "p"], new Map([["after-id", "null"]]), WS, noStdin)).afterId,
    ).toBe("null");
    const stdin: CliIo = { ...noStdin, stdin: async () => '{"b":2}' };
    expect((await inputFor(props, ["x"], new Map([["set", "-"]]), WS, stdin)).set).toEqual({
      b: 2,
    });
    // Without stdin, - is the literal value.
    const write = command("doc", "write");
    expect((await inputFor(write, ["x"], new Map([["markdown", "-"]]), WS, noStdin)).markdown).toBe(
      "-",
    );
  });

  test("a positional may be given as a flag by its key", async () => {
    expect(
      await inputFor(command("doc", "create"), [], new Map([["title", "T"]]), WS, noStdin),
    ).toEqual({ title: "T", workspaceId: WS });
  });

  test("global flags are not input", async () => {
    const flags = new Map<string, string | true>([
      ["vault", "/v"],
      ["db", "/d"],
      ["json", "true"],
    ]);
    expect(await inputFor(command("doc", "get"), ["x"], flags, WS, noStdin)).toEqual({ id: "x" });
  });
});

describe("format", () => {
  test("tree entries, hits, documents and the rest", () => {
    expect(
      format({
        entries: [
          { title: "A", id: "1" },
          { title: "B", id: "2", depth: 1, deletedAt: "2026-01-01" },
        ],
      }),
    ).toBe("A  1\n  B  2  (in trash)");
    expect(format({ hits: [{ title: "A", id: "1", snippet: "a <mark>b</mark> c" }] })).toBe(
      "A  1\n  a b c",
    );
    expect(format({ document: { title: "A", id: "1", properties: { n: 1 } }, body: null })).toBe(
      "# A  1\nn: 1\n\n(no body)",
    );
    expect(format({ ok: true })).toBe('{\n  "ok": true\n}');
    expect(format(null)).toBe("null");
  });
});

describe("resolveVault", () => {
  test("--vault, then LYDIE_VAULT, then a marked current folder", () => {
    const cwd = tempDir();
    const io = (env: Record<string, string>) => ({ ...noStdin, env, cwd });
    expect(resolveVault(new Map([["vault", "sub"]]), io({ LYDIE_VAULT: "/elsewhere" }))).toBe(
      join(cwd, "sub"),
    );
    expect(resolveVault(new Map(), io({ LYDIE_VAULT: "/elsewhere" }))).toBe(
      resolve(cwd, "/elsewhere"),
    );
    // A relative LYDIE_VAULT is relative to the CLI's working directory.
    expect(resolveVault(new Map(), io({ LYDIE_VAULT: "rel" }))).toBe(join(cwd, "rel"));
    expect(resolveVault(new Map(), io({}))).toBeNull();
    // `--vault` without a value is ignored, not taken as the folder "true".
    expect(resolveVault(new Map([["vault", true]]), io({}))).toBeNull();
    mkdirSync(join(cwd, ".obsidian"));
    expect(resolveVault(new Map(), io({}))).toBe(cwd);
    rmSync(join(cwd, ".obsidian"), { recursive: true });
    mkdirSync(join(cwd, ".lydie"));
    expect(resolveVault(new Map(), io({}))).toBe(cwd);
  });
});

describe("errors and exit codes", () => {
  test("pre-vault errors honour --json", async () => {
    const noVault = await run(["doc", "tree", "--json"], { cwd: tempDir() });
    expect(noVault.code).toBe(1);
    expect(noVault.out).toBe("");
    expect(JSON.parse(noVault.err)).toEqual({
      error: { message: "No vault: pass --vault <folder> or set LYDIE_VAULT." },
    });
    const mcp = await run(["mcp", "--json"], { cwd: tempDir() });
    expect(JSON.parse(mcp.err).error.message).toStartWith("No vault");
    const unknown = await run(["nope", "--json"]);
    expect(unknown.code).toBe(1);
    expect(JSON.parse(unknown.err)).toEqual({
      error: { message: 'Unknown command "lydie nope". Run lydie --help.' },
    });
  });

  test("--no-x=<value> is rejected on the command line", async () => {
    const env = setup();
    const r = await inVault(["doc", "get", MISSING_ID, "--no-include-body=false"], env);
    expect(r.code).toBe(1);
    expect(r.err).toBe("error: --no-include-body takes no value");
  });

  test("no vault", async () => {
    const r = await run(["doc", "tree"], { cwd: tempDir() });
    expect(r).toEqual({
      code: 1,
      out: "",
      err: "No vault: pass --vault <folder> or set LYDIE_VAULT.",
    });
    const mcp = await run(["mcp"], { cwd: tempDir() });
    expect(mcp.code).toBe(1);
    expect(mcp.err).toContain("No vault");
  });

  test("a vault that does not exist or is a file", async () => {
    const base = tempDir();
    const db = join(base, "db.sqlite");
    const missing = await run(["doc", "tree", "--vault", "nowhere", "--db", db], { cwd: base });
    expect(missing).toEqual({
      code: 1,
      out: "",
      err: `error: No such folder: ${join(base, "nowhere")}`,
    });
    // Nothing is created for a missing folder.
    expect(readdirSync(base)).toEqual([]);
    const viaEnv = await run(["doc", "tree", "--db", db], {
      cwd: base,
      env: { LYDIE_VAULT: join(base, "gone") },
    });
    expect(viaEnv.err).toBe(`error: No such folder: ${join(base, "gone")}`);
    writeFileSync(join(base, "file.md"), "x");
    const file = await run(["doc", "tree", "--vault", "file.md", "--db", db], { cwd: base });
    expect(file.code).toBe(1);
    expect(file.err).toContain("Not a folder");
    const mcp = await run(["mcp", "--stdio", "--vault", "nowhere"], { cwd: base });
    expect(mcp.code).toBe(1);
    expect(mcp.err).toContain("No such folder");
  });

  test("unknown commands, flags and bad values go to stderr with exit 1", async () => {
    const env = setup();
    const cases: [string[], string][] = [
      [["nope"], 'Unknown command "lydie nope". Run lydie --help.'],
      [["doc"], 'Unknown command "lydie doc"'],
      [["doc", "tree", "--nope"], "Unknown flag --nope"],
      [["doc", "get", "a", "b"], 'Too many arguments for "lydie doc get"'],
      [["search", "q", "--limit", "many"], "--limit must be an integer"],
      [["doc", "props", "x", "--set", "{"], "--set must be JSON"],
      [["doc", "get", MISSING_ID, "--include-body=maybe"], "--include-body is true or false"],
    ];
    for (const [args, message] of cases) {
      const r = await inVault(args, env);
      expect(r.code).toBe(1);
      expect(r.out).toBe("");
      expect(r.err).toContain(message);
    }
  });

  test("missing required arguments are the contract's invalid_input", async () => {
    const env = setup();
    for (const args of [["doc", "rename"], ["doc", "get"], ["search"], ["thread", "move", "x"]]) {
      const r = await inVault(args, env);
      expect(r.code).toBe(1);
      expect(r.out).toBe("");
      expect(r.err).toStartWith("error (invalid_input)");
    }
  });

  test("not found and --json errors", async () => {
    const env = setup();
    const text = await inVault(["doc", "get", MISSING_ID], env);
    expect(text.code).toBe(1);
    expect(text.err).toMatch(/^error \(not_found\)/);
    const json = await inVault(["doc", "get", MISSING_ID, "--json"], env);
    expect(json.code).toBe(1);
    expect(json.out).toBe("");
    const parsed = JSON.parse(json.err) as { error: { code: string; message: string } };
    expect(parsed.error.code).toBe("not_found");
    expect(typeof parsed.error.message).toBe("string");
    // Errors from the CLI itself are JSON too.
    const flag = await inVault(["doc", "tree", "--nope", "--json"], env);
    expect(JSON.parse(flag.err)).toEqual({
      error: { message: 'Unknown flag --nope for "lydie doc tree"' },
    });
  });
});

describe("a temporary vault", () => {
  test("success prints only to stdout; text and --json output", async () => {
    const env = setup();
    const text = await inVault(["doc", "tree"], env);
    expect(text.code).toBe(0);
    expect(text.err).toBe("");
    expect(text.out).toMatch(/^Notes {2}\S+\n {2}Idea {2}\S+$/);
    const json = await inVault(["doc", "tree", "--json"], env);
    expect(json.err).toBe("");
    const entries = (JSON.parse(json.out) as { entries: { title: string }[] }).entries;
    expect(entries.map((e) => e.title)).toEqual(["Notes", "Idea"]);
    // --json before the command words works too.
    const first = await run(["--json", "doc", "tree", "--vault", env.vault, "--db", env.db]);
    expect(JSON.parse(first.out)).toEqual(JSON.parse(json.out));
  });

  test("create, nest, read back, trash and restore documents", async () => {
    const env = setup();
    const tree = async () =>
      (
        JSON.parse((await inVault(["doc", "tree", "--json", "--include-deleted"], env)).out) as {
          entries: { id: string; title: string; deletedAt: string | null }[];
        }
      ).entries;
    const notes = (await tree()).find((e) => e.title === "Notes")!;

    const created = await inVault(
      [
        "doc",
        "create",
        "Plan",
        "--parent-id",
        notes.id,
        "--markdown",
        "# Steps\n\n- one\n- two\n",
        "--json",
      ],
      env,
    );
    expect(created.code).toBe(0);
    const id = (JSON.parse(created.out) as { id: string }).id;
    const path = join(env.vault, "Notes/Plan.md");
    expect(readFileSync(path, "utf8")).toBe(`---\nid: ${id}\n---\n# Steps\n\n- one\n- two\n`);

    const got = await inVault(["doc", "get", id], env);
    expect(got.out).toBe(`# Plan  ${id}\n\n# Steps\n\n- one\n- two\n`);
    const noBody = await inVault(["doc", "get", id, "--no-include-body", "--json"], env);
    expect((JSON.parse(noBody.out) as { body: unknown }).body).toBeNull();

    // Edits from stdin keep the front matter.
    const written = await inVault(["doc", "write", id, "--markdown", "-"], env, {
      stdin: async () => "Done.\n",
    });
    expect(written.code).toBe(0);
    expect(readFileSync(path, "utf8")).toBe(`---\nid: ${id}\n---\nDone.\n`);

    const ls = await inVault(["doc", "ls", "--parent-id", notes.id], env);
    expect(ls.out).toContain(`Plan  ${id}`);

    expect((await inVault(["doc", "rm", id], env)).code).toBe(0);
    expect(existsSync(path)).toBe(false);
    expect((await tree()).find((e) => e.id === id)?.deletedAt).toBeTruthy();
    const trash = await inVault(["trash", "ls"], env);
    expect(trash.out).toContain(id);

    expect((await inVault(["doc", "restore", id], env)).code).toBe(0);
    expect(readFileSync(path, "utf8")).toBe(`---\nid: ${id}\n---\nDone.\n`);

    expect((await inVault(["doc", "mv", id, "null"], env)).code).toBe(0);
    expect(existsSync(join(env.vault, "Plan.md"))).toBe(true);
    expect(existsSync(path)).toBe(false);
  });

  test("relative --db and --vault resolve against the working directory", async () => {
    const env = setup();
    const r = await run(["doc", "tree", "--vault", "vault", "--db", "rel.sqlite"], {
      cwd: env.base,
    });
    expect(r.code).toBe(0);
    expect(existsSync(join(env.base, "rel.sqlite"))).toBe(true);
  });

  test("workspace export writes the zip into the working directory", async () => {
    const env = setup();
    const out = join(env.base, "out");
    mkdirSync(out);
    const r = await inVault(["workspace", "export"], env, { cwd: out });
    expect(r.code).toBe(0);
    expect(readdirSync(out).some((f) => f.endsWith(".zip"))).toBe(true);
  });
});
