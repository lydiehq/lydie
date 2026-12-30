// The ProseMirror and Yjs libraries Plume is pinned to, and what the npm registry has of them.
import { join } from "node:path";

const PACKAGES = ["plume", "plume-web", "plume-yjs"];
const OURS = /^(?:prosemirror-|yjs$|lib0$|y-protocols$|@tiptap\/y-tiptap$)/;
// As the repository's installs do (`minimumReleaseAge`): a hijacked release is likely pulled by then.
const WAIT = 3 * 86_400_000;

type Fields = Record<string, Record<string, string> | undefined>;
export type Manifest = {
  version: string;
  dependencies?: Record<string, string>;
  dist: { tarball: string; integrity: string };
};
export type Registry = {
  "dist-tags": { latest: string };
  repository?: { url?: string };
  time: Record<string, string>;
  versions: Record<string, Manifest>;
};

export async function pinned(): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const name of PACKAGES) {
    const file = Bun.file(join(import.meta.dir, `../../${name}/package.json`));
    const manifest = (await file.json()) as Fields;
    for (const field of ["dependencies", "devDependencies"]) {
      for (const [dependency, version] of Object.entries(manifest[field] ?? {}))
        if (OURS.test(dependency)) found.set(dependency, version);
    }
  }
  return new Map([...found].sort(([a], [b]) => (a < b ? -1 : 1)));
}

export async function ask<T>(url: string): Promise<T | null> {
  const response = await fetch(url, { headers: { accept: "application/json" } });
  return response.ok ? ((await response.json()) as T) : null;
}

export async function registryOf(name: string): Promise<Registry> {
  const registry = await ask<Registry>(`https://registry.npmjs.org/${name}`);
  if (!registry) throw new Error(`The registry did not answer about ${name}`);
  return registry;
}

// The latest release, once it is old enough to try.
export function newest({ "dist-tags": { latest }, time }: Registry): string | null {
  return Date.now() - Date.parse(time[latest] ?? "") > WAIT ? latest : null;
}
