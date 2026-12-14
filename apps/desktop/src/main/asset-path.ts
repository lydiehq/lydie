import { stat } from "node:fs/promises";
import path, { extname, join, resolve } from "node:path";

// Whether `target` is `root` or below it, both absolute. The same rule as @lydie/bridge-fs's
// `isInside`. On Windows the comparison ignores case (path.win32.relative does), another drive
// or share is outside, and a `\\?\` prefix is read as the plain path it stands for.
export function isInside(root: string, target: string, paths: typeof path.posix = path): boolean {
  const plain = (p: string) =>
    paths.sep === "\\" ? p.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "") : p;
  const rel = paths.relative(plain(root), plain(target));
  return (
    rel === "" || (!rel.startsWith(`..${paths.sep}`) && rel !== ".." && !paths.isAbsolute(rel))
  );
}

// Resolves a request path to a file under `root`, or null when it escapes. Paths without an
// extension fall back to index.html so client-side routes survive a reload.
export async function resolveAsset(root: string, pathname: string): Promise<string | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const file = resolve(root, `.${decoded}`);
  if (!isInside(root, file)) return null;
  const found = await stat(file).then(
    (stats) => stats.isFile(),
    () => false,
  );
  if (found) return file;
  if (extname(decoded) === "") return join(root, "index.html");
  return null;
}
