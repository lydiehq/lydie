// Database files for tests, in the system's temp folder (TEMP on Windows). Without `node:os` and
// `node:fs`, which this package does not import.
const root = (process.env.TMPDIR ?? process.env.TEMP ?? "/tmp").replace(/[\\/]$/, "");
const paths = new Set<string>();

export function tempDatabase(): string {
  const path = `${root}/lydie-app-${crypto.randomUUID()}.sqlite`;
  paths.add(path);
  return path;
}

// For `afterEach`, once the stores are closed.
export async function removeTempDatabases(): Promise<void> {
  for (const path of paths) {
    paths.delete(path);
    for (const suffix of ["", "-wal", "-shm"]) {
      const file = Bun.file(path + suffix);
      if (await file.exists()) await file.delete();
    }
  }
}
