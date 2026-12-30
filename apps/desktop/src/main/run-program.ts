import { execFile } from "node:child_process";

import type { Exec } from "./send-to.ts";

const TIMEOUT_MS = 120_000;

// Runs a program with these arguments, never through a shell, and gives back what it printed.
export const runProgram: Exec = (file, args) =>
  new Promise((resolve) => {
    execFile(
      file,
      [...args],
      { timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        const output = `${stdout}${stderr}`.trim();
        if (!error) return resolve({ code: 0, output });
        const code = typeof error.code === "number" ? error.code : null;
        resolve({ code, output: output || error.message });
      },
    );
  });
