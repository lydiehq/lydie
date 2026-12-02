import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const electronBinary = createRequire(import.meta.url)("electron") as string;
const mainScript = resolve(import.meta.dirname, "../out/main/index.js");

// Starts Lydie again while it runs, to the new process's end (it quits once it has handed its
// arguments over).
export function startAgain(args: string[], env: Record<string, string>): Promise<number | null> {
  return new Promise((done, fail) => {
    const child = spawn(electronBinary, [mainScript, ...args], { env, stdio: "inherit" });
    const timer = setTimeout(() => {
      child.kill();
      fail(new Error("the second instance did not quit"));
    }, 30_000);
    child.once("error", fail);
    child.once("exit", (code) => {
      clearTimeout(timer);
      done(code);
    });
  });
}
