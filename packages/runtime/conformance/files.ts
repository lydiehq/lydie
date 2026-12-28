import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { Recording, Seed } from "./recording.ts";

const root = import.meta.dir;
export const recordingsDir = join(root, "recordings");
const seedsDir = join(root, "seeds");

export function readRecordings(): Map<string, Recording> {
  const out = new Map<string, Recording>();
  for (const file of readdirSync(recordingsDir, { recursive: true, encoding: "utf8" }).sort()) {
    if (!file.endsWith(".json")) continue;
    const text = readFileSync(join(recordingsDir, file), "utf8");
    out.set(file.replace(/\.json$/, "").replaceAll("\\", "/"), JSON.parse(text) as Recording);
  }
  if (!out.size) throw new Error(`No recordings in ${recordingsDir}`);
  return out;
}

export function readSeed(name: string): Seed {
  return JSON.parse(readFileSync(join(seedsDir, `${name}.json`), "utf8")) as Seed;
}

const text = (value: unknown) => `${JSON.stringify(value)}\n`;

export function writeRecording(name: string, recording: Recording): string {
  const path = join(recordingsDir, `${name}.json`);
  mkdirSync(dirname(path), { recursive: true });
  const { steps, ...head } = recording;
  // A step a line, so that a diff shows which of them changed.
  const lines = steps.map((step) => JSON.stringify(step)).join(",\n");
  writeFileSync(path, `${JSON.stringify(head).slice(0, -1)},"steps":[\n${lines}\n]}\n`);
  return path;
}

export function writeSeed(seed: Seed): void {
  mkdirSync(seedsDir, { recursive: true });
  writeFileSync(join(seedsDir, `${seed.name}.json`), text(seed));
}

export function clearRecorded(): void {
  for (const folder of ["operations", "refusals", "stories", "found"]) {
    const path = join(recordingsDir, folder);
    if (existsSync(path)) rmSync(path, { recursive: true });
  }
}
