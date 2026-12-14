import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export type FileWriter = {
  // Replaces the file with `data` (null deletes it) after the writes before it. Each goes to a
  // temporary file renamed over the target, so the file is never half written. A failed write
  // rejects only its own promise: the next one still runs.
  write(data: string | null): Promise<void>;
  // Resolves once no write is pending, including ones queued while waiting.
  idle(): Promise<void>;
};

export function fileWriter(file: string, options: { mode?: number } = {}): FileWriter {
  let last: Promise<void> = Promise.resolve();
  return {
    write(data) {
      const done = last.then(async () => {
        if (data === null) {
          await rm(file, { force: true });
          return;
        }
        await mkdir(dirname(file), { recursive: true });
        await writeFile(`${file}.tmp`, data, { mode: options.mode });
        await rename(`${file}.tmp`, file);
      });
      last = done.catch(() => {});
      return done;
    },
    async idle() {
      let waited: Promise<void>;
      do {
        waited = last;
        await waited;
      } while (waited !== last);
    },
  };
}
