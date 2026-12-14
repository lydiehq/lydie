import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { execArgument, registerAppImageScheme } from "./linux-scheme.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// What a launcher reads back: the string escapes first (\\\\ is one backslash), then Exec's quotes.
test("a path with spaces and shell characters survives both layers of a desktop entry", () => {
  expect(execArgument("/home/ada/Apps/Lydie.AppImage")).toBe('"/home/ada/Apps/Lydie.AppImage"');
  expect(execArgument("/home/ada/My Apps/Lydie 2.0.AppImage")).toBe(
    '"/home/ada/My Apps/Lydie 2.0.AppImage"',
  );
  expect(execArgument("/tmp/a$b")).toBe('"/tmp/a\\\\$b"');
  expect(execArgument("/tmp/100%/Lydie.AppImage")).toBeNull();
  expect(execArgument('/tmp/a"b`c')).toBe('"/tmp/a\\\\"b\\\\`c"');
  expect(execArgument("/tmp/a\\b")).toBe('"/tmp/a\\\\\\\\b"');
  expect(execArgument("/tmp/a\nExec=evil")).toBeNull();
});

test("the entry starts this AppImage and is made the scheme's handler", async () => {
  const data = mkdtempSync(join(tmpdir(), "lydie-scheme-"));
  dirs.push(data);
  const ran: string[][] = [];
  const file = await registerAppImageScheme({
    appImage: "/home/ada/Lydie.AppImage",
    scheme: "lydie",
    env: { XDG_DATA_HOME: data },
    run: async (command, args) => void ran.push([command, ...args]),
  });
  expect(file).toBe(join(data, "applications", "lydie-url-handler.desktop"));
  const lines = readFileSync(file, "utf8").split("\n");
  expect(lines).toContain('Exec="/home/ada/Lydie.AppImage" %U');
  expect(lines).toContain("MimeType=x-scheme-handler/lydie;");
  expect(ran).toEqual([
    ["xdg-mime", "default", "lydie-url-handler.desktop", "x-scheme-handler/lydie"],
  ]);
});
