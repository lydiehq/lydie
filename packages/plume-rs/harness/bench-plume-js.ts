// The JavaScript side of `bench-plume.ts`: Plume's host as PlumeKit's bundle has it, in `jsc`.
import { createHost } from "../../plume/src/index";

// Each measure is a session's calls: `before` once, then `each`, timed one by one.
export type Call = [method: string, ...args: (string | number)[]];
export type Measure = { open: string; before: Call[]; each: Call[] };

const shell = globalThis as unknown as {
  BENCH?: Measure[];
  // A file with what a host sends `open`, for its memory alone.
  OPEN?: string;
  readFile: (path: string) => string;
  preciseTime: () => number;
  print: (line: string) => void;
};

if (shell.OPEN) {
  const [config] = JSON.parse(shell.readFile(shell.OPEN)) as [string];
  shell.print(String((createHost().open as (config: string) => string)(config).length));
}

if (shell.BENCH) {
  const host = createHost() as unknown as Record<string, (...args: unknown[]) => string>;
  const results = shell.BENCH.map(({ open, before, each }) => {
    const start = shell.preciseTime();
    const { id } = JSON.parse(/^\{"id":\d+/.exec(host.open!(open))![0] + "}") as { id: number };
    const opened = (shell.preciseTime() - start) * 1e6;
    for (const [method, ...args] of before) host[method]!(id, ...args);
    const times = each.map(([method, ...args]) => {
      const from = shell.preciseTime();
      host[method]!(id, ...args);
      return (shell.preciseTime() - from) * 1e6;
    });
    host.close!(id);
    return times.length ? times : [opened];
  });
  shell.print(JSON.stringify(results));
}
