import { dirname } from "node:path";

/** The folder of the package a file is in. `paths`: another system's. */
export function packageDir(file: string, name: string, paths = { dirname }): string {
  const end = `/node_modules/${name}`;
  let dir = paths.dirname(file);
  while (!dir.replaceAll("\\", "/").endsWith(end)) {
    const outer = paths.dirname(dir);
    if (outer === dir) throw new Error(`${file} is not in ${end}`);
    dir = outer;
  }
  return dir;
}
