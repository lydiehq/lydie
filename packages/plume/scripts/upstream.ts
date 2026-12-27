// `bun run upstream`: what changed in the libraries Plume is pinned to. Lists each with a newer
// release, its tests that changed since the pinned version (what a port to another language runs
// again) and what the releases say. Asks the npm registry and the libraries' repositories, so it is
// for a person or a weekly job, never a test. Exits 1 when something is behind.
import { join } from "node:path";

const PACKAGES = ["plume", "plume-web", "plume-yjs"];
const OURS = /^(?:prosemirror-|yjs$|lib0$|y-protocols$|@tiptap\/y-tiptap$)/;

type Fields = Record<string, Record<string, string> | undefined>;
type Registry = {
  "dist-tags": { latest: string };
  repository?: { url?: string };
  time: Record<string, string>;
};
type Commit = { commit: { message: string }; files?: { filename: string }[] };
type Compared = { commits?: Commit[]; files?: { filename: string }[] };

const pinned = new Map<string, string>();
for (const name of PACKAGES) {
  const file = Bun.file(join(import.meta.dir, `../../${name}/package.json`));
  const manifest = (await file.json()) as Fields;
  for (const field of ["dependencies", "devDependencies"]) {
    for (const [dependency, version] of Object.entries(manifest[field] ?? {}))
      if (OURS.test(dependency)) pinned.set(dependency, version);
  }
}

async function ask<T>(url: string): Promise<T | null> {
  const response = await fetch(url, { headers: { accept: "application/json" } });
  return response.ok ? ((await response.json()) as T) : null;
}

// Its test files that differ between two releases, from the repository the registry names; null when
// that has no answer (another tag scheme, a repository of many packages).
async function changedTests(url: string, name: string, from: string, to: string) {
  const found = /(github\.com|code\.haverbeke\.berlin)[/:]([^/]+)\/([^/]+?)(?:\.git)?$/.exec(url);
  if (!found) return null;
  const [, host, owner, repository] = found;
  const api =
    host === "github.com" ? "https://api.github.com/repos" : `https://${host}/api/v1/repos`;
  for (const tag of ["", "v", `${name}@`]) {
    const range = [from, to].map((version) => encodeURIComponent(tag + version)).join("...");
    const compared = await ask<Compared>(`${api}/${owner}/${repository}/compare/${range}`);
    if (!compared) continue;
    const commits = compared.commits ?? [];
    const files = compared.files ?? commits.flatMap((commit) => commit.files ?? []);
    return {
      tests: [...new Set(files.map(({ filename }) => filename))]
        .filter((file) => /(?:^|\/)(?:tests?|__tests__)\/|\.tests?\./.test(file))
        .sort(),
      commits: commits
        .map(({ commit }) => commit.message.split("\n")[0]!)
        .filter((line) => !/^(?:Mark version|Merge )/.test(line)),
    };
  }
  return null;
}

let behind = 0;
for (const [name, version] of [...pinned].sort(([a], [b]) => (a < b ? -1 : 1))) {
  const registry = await ask<Registry>(`https://registry.npmjs.org/${name}`);
  if (!registry) {
    console.log(`${name} ${version}: the registry did not answer`);
    behind++;
    continue;
  }
  const { latest } = registry["dist-tags"];
  if (latest === version) {
    console.log(`${name} ${version}: the latest`);
    continue;
  }
  behind++;
  console.log(`${name} ${version} → ${latest} (${registry.time[latest]?.slice(0, 10)})`);
  const changes = await changedTests(registry.repository?.url ?? "", name, version, latest);
  if (!changes) {
    console.log("  compare by hand: its repository has no such tags");
    continue;
  }
  for (const line of changes.commits) console.log(`  - ${line}`);
  console.log(`  tests changed: ${changes.tests.join(", ") || "none"}`);
}
console.log(behind ? `\n${behind} to look at` : "\nnothing new");
process.exit(behind ? 1 : 0);
