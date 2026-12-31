// S6 baseline: launches the packaged app (`bun run package:dir` first) several times and reports
// bundle size, time from spawn to first contentful paint, to the workspace being ready and to the
// first row of the sidebar, and idle memory per process type. Each run opens a
// new folder with a few notes (`--start-screen`: no folder, the start screen).
//   bun scripts/measure.ts [path/to/Lydie.app] [--runs=5] [--idle=5000] [--start-screen] [--check]
// Elsewhere than on macOS the path is the packaged executable's. --check: fails over BUDGETS.
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const args = process.argv.slice(2);
const option = (name: string, fallback: number) =>
  Number(args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? fallback);
const runs = option("runs", 5);
const startScreen = args.includes("--start-screen");
const idleMs = option("idle", 5000);
const appPath = resolve(
  args.find((a) => !a.startsWith("--")) ??
    join(import.meta.dirname, "../dist", `mac-${process.arch}`, "Lydie.app"),
);
const binary =
  process.platform === "darwin" ? join(appPath, "Contents", "MacOS", "Lydie") : appPath;

type Measurement = {
  mainStartedAt: number;
  firstPaintAt: number;
  workspaceReadyAt: number | null;
  firstRowAt: number | null;
  memoryKB: Record<string, number>;
  totalKB: number;
  processes: { pid: number; type: string }[];
};

// macOS physical footprint (what Activity Monitor shows), in MB per process type. Working-set
// numbers from Electron count shared framework pages once per process and overstate memory.
function footprint(processes: { pid: number; type: string }[]): Record<string, number> | null {
  if (process.platform !== "darwin") return null;
  const out: Record<string, number> = {};
  for (const { pid, type } of processes) {
    const result = spawnSync("footprint", ["-f", "bytes", "-p", String(pid)], { encoding: "utf8" });
    const match = /Footprint:\s+(\d+)\s+B/.exec(result.stdout);
    if (match?.[1]) out[type] = (out[type] ?? 0) + Number(match[1]) / 1024 / 1024;
  }
  return out;
}

async function measureOnce(): Promise<
  Measurement & { spawnedAt: number; physical: Record<string, number> | null }
> {
  const userData = await mkdtemp(join(tmpdir(), "lydie-measure-"));
  const folder = join(userData, "Notes");
  if (!startScreen) {
    await mkdir(folder);
    for (let i = 1; i <= 20; i++) await writeFile(join(folder, `Note ${i}.md`), `Note ${i}.\n`);
  }
  try {
    const spawnedAt = Date.now();
    const child = spawn(binary, startScreen ? [] : [`--open-folder=${folder}`], {
      env: {
        ...process.env,
        LYDIE_MEASURE: "1",
        LYDIE_MEASURE_IDLE_MS: String(idleMs),
        LYDIE_USER_DATA: userData,
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    let output = "";
    const line = await new Promise<string>((resolve, reject) => {
      child.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        const found = output.split("\n").find((l) => l.startsWith("LYDIE_MEASURE "));
        if (found && output.includes("\n", output.indexOf(found))) resolve(found);
      });
      child.on("exit", () => reject(new Error(`App exited without a measurement:\n${output}`)));
    });
    const measurement = JSON.parse(line.slice("LYDIE_MEASURE ".length)) as Measurement;
    const physical = footprint(measurement.processes);
    child.kill("SIGTERM");
    await new Promise((done) => child.on("exit", done));
    return { spawnedAt, ...measurement, physical };
  } finally {
    await rm(userData, { recursive: true, force: true });
  }
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
};

const appFolder = process.platform === "darwin" ? appPath : dirname(appPath);
const size = spawnSync("du", ["-sk", appFolder], { encoding: "utf8" }).stdout.split("\t")[0];
console.log(`App: ${appPath}`);
console.log(`Unpacked size: ${(Number(size) / 1024).toFixed(1)} MB`);

const results = [];
for (let i = 0; i < runs; i++) {
  const r = await measureOnce();
  const row = {
    run: i + 1,
    toMainMs: r.mainStartedAt - r.spawnedAt,
    toFirstPaintMs: Math.round(r.firstPaintAt - r.spawnedAt),
    toReadyMs: r.workspaceReadyAt === null ? null : Math.round(r.workspaceReadyAt - r.spawnedAt),
    toFirstRowMs: r.firstRowAt === null ? null : Math.round(r.firstRowAt - r.spawnedAt),
    workingSetMB: +(r.totalKB / 1024).toFixed(1),
    footprintMB: r.physical
      ? +Object.values(r.physical)
          .reduce((a, b) => a + b, 0)
          .toFixed(1)
      : null,
    ...Object.fromEntries(
      Object.entries(r.physical ?? {}).map(([type, mb]) => [type, +mb.toFixed(1)]),
    ),
  };
  results.push(row);
}
console.table(results);
const medians = {
  firstPaintMs: median(results.map((r) => r.toFirstPaintMs)),
  readyMs: median(results.flatMap((r) => r.toReadyMs ?? [])),
  firstRowMs: median(results.flatMap((r) => r.toFirstRowMs ?? [])),
  workingSetMB: median(results.map((r) => r.workingSetMB)),
  footprintMB: median(results.map((r) => r.footprintMB ?? Number.NaN)),
};
console.log(
  `Median: first paint ${medians.firstPaintMs} ms, workspace ready ${medians.readyMs} ms, ` +
    `first sidebar row ${medians.firstRowMs} ms, idle working set ${medians.workingSetMB} MB, ` +
    `idle footprint ${medians.footprintMB} MB (after ${idleMs} ms)`,
);

// Far above what a laptop takes (0.6 s to the first paint, 262 MB unpacked), so that a slow shared
// runner passes and only something that became many times worse fails.
const BUDGETS = { sizeMB: 500, firstPaintMs: 10_000, readyMs: 15_000, workingSetMB: 2_000 };

if (args.includes("--check")) {
  const measured = { ...medians, sizeMB: Number(size) / 1024 };
  const over = (Object.keys(BUDGETS) as (keyof typeof BUDGETS)[]).filter(
    // What was not measured (NaN) is over.
    (name) => !(measured[name] <= BUDGETS[name]),
  );
  for (const name of over) console.error(`${name}: ${measured[name]}, over ${BUDGETS[name]}`);
  if (over.length) process.exit(1);
}
