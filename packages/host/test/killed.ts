import { expect } from "bun:test";

import type { Subprocess } from "bun";

// Windows has no signals: a process that is killed there ends with 1.
export function expectKilled({ signalCode, exitCode }: Subprocess) {
  if (process.platform === "win32") expect(exitCode).toBe(1);
  else expect(signalCode).toBe("SIGKILL");
}
