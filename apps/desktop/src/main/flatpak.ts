import { existsSync } from "node:fs";

// The Flatpak app id when Lydie runs in a Flatpak sandbox, else null. Flatpak puts /.flatpak-info
// in every sandbox; FLATPAK_ID alone could be inherited from a sandboxed app that started this one.
export function flatpakAppId(
  env: NodeJS.ProcessEnv = process.env,
  inSandbox = existsSync("/.flatpak-info"),
): string | null {
  return inSandbox ? env.FLATPAK_ID || null : null;
}
