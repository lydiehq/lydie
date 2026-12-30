import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { SendTarget } from "@lydie/platform";

import { commandArgs, safeFileName, SendTo, SHORTCUTS_CLI } from "./send-to.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lydie-send-test-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

type Call = { file: string; args: readonly string[] };

function setup(
  options: {
    platform?: NodeJS.Platform;
    agree?: boolean;
    program?: string | null;
    code?: number;
  } = {},
) {
  let saved: SendTarget[] = [];
  const calls: Call[] = [];
  const asked: string[] = [];
  const sendTo = new SendTo({
    platform: options.platform ?? "darwin",
    load: () => saved,
    save: (targets) => {
      saved = targets;
    },
    confirm: (message, detail) => {
      asked.push(`${message}\n${detail}`);
      return Promise.resolve(options.agree ?? true);
    },
    pickProgram: () =>
      Promise.resolve(options.program === undefined ? "/bin/tool" : options.program),
    exec: (file, args) => {
      calls.push({ file, args });
      return Promise.resolve({ code: options.code ?? 0, output: "done" });
    },
    dir,
  });
  return { sendTo, calls, asked, saved: () => saved };
}

describe("adding a target", () => {
  test("a program is the one picked in the system's dialog, shown with its arguments", async () => {
    const { sendTo, asked, saved } = setup({ program: "/usr/local/bin/invoice" });
    const target = await sendTo.add({
      kind: "command",
      name: "File invoice",
      args: ["--file", "{pdf}"],
      parts: ["pdf"],
    });
    expect(target).toMatchObject({ kind: "command", target: "/usr/local/bin/invoice" });
    expect(asked[0]).toContain("/usr/local/bin/invoice --file {pdf}");
    expect(saved()).toEqual([target!]);
  });

  test.each([
    ["declining the question", { agree: false }],
    ["cancelling the picker", { program: null }],
  ])("%s keeps nothing", async (_name, options) => {
    const { sendTo, saved } = setup(options);
    expect(
      await sendTo.add({ kind: "command", name: "Tool", args: [], parts: ["json"] }),
    ).toBeNull();
    expect(saved()).toEqual([]);
  });

  test("a shortcut is refused where the system has none", async () => {
    const { sendTo, saved } = setup({ platform: "linux" });
    await expect(
      sendTo.add({ kind: "shortcut", name: "Mail it", shortcut: "Mail PDF", parts: ["pdf"] }),
    ).rejects.toThrow("Shortcuts need macOS");
    expect(saved()).toEqual([]);
  });
});

describe("sending", () => {
  const files = [
    { part: "json" as const, name: "Invoice 14.json", content: '{"title":"Invoice 14"}' },
    { part: "pdf" as const, name: "../Invoice 14.pdf", content: new Uint8Array([37, 80, 68, 70]) },
  ];

  test("a program gets the files it asked for, written inside the run's own folder", async () => {
    const { sendTo, calls } = setup();
    const target = await sendTo.add({
      kind: "command",
      name: "Tool",
      args: ["--data={json}", "{pdf}", "{markdown}"],
      parts: ["json", "pdf", "markdown"],
    });
    expect(await sendTo.run(target!.id, files)).toEqual({ ok: true, output: "done" });
    const [call] = calls;
    expect(call!.file).toBe("/bin/tool");
    const [data, pdf, ...rest] = call!.args;
    expect(rest).toEqual([]);
    const json = data!.replace("--data=", "");
    expect(await readFile(json, "utf8")).toBe('{"title":"Invoice 14"}');
    expect([...(await readFile(pdf!))]).toEqual([37, 80, 68, 70]);
    expect(dirname(pdf!)).toBe(dirname(json));
    expect(dirname(dirname(pdf!))).toBe(dir);
  });

  test("a shortcut gets them as its input, and a failure is reported", async () => {
    const { sendTo, calls } = setup({ code: 1 });
    const target = await sendTo.add({
      kind: "shortcut",
      name: "Mail it",
      shortcut: "Mail PDF",
      parts: ["pdf"],
    });
    expect((await sendTo.run(target!.id, files)).ok).toBe(false);
    expect(calls[0]!.file).toBe(SHORTCUTS_CLI);
    expect(calls[0]!.args.slice(0, 3)).toEqual(["run", "Mail PDF", "--input-path"]);
    expect(calls[0]!.args).toHaveLength(4);
  });

  test("only a saved target runs", async () => {
    const { sendTo, calls } = setup();
    await expect(sendTo.run("/bin/sh", files)).rejects.toThrow("This target was removed");
    expect(calls).toEqual([]);
  });
});

test("arguments without placeholders are the files in order", () => {
  const paths = new Map([
    ["json", "/t/a.json"],
    ["pdf", "/t/a.pdf"],
  ] as const);
  expect(commandArgs([], paths)).toEqual(["/t/a.json", "/t/a.pdf"]);
  expect(commandArgs(["-a", "Mail", "{pdf}"], paths)).toEqual(["-a", "Mail", "/t/a.pdf"]);
});

test("a file's name cannot leave its folder", () => {
  expect(safeFileName("../../etc/passwd")).toBe("-..-etc-passwd");
  expect(safeFileName("..")).toBe("page");
});
