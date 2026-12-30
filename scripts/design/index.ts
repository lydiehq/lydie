// What the native apps draw with, from the web's own: the theme in Swift, Kotlin and the design tokens format,
// the icon font and the covers' colours.
//
//   bun run design           writes them
//   bun run design:check     fails when one is out of date
import { designFiles, outOfDate, pathOf } from "./outputs.ts";

if (process.argv.includes("--check")) {
  const stale = await outOfDate();
  if (stale.length > 0) {
    console.error(`Out of date, run bun run design:\n  ${stale.join("\n  ")}`);
    process.exit(1);
  }
} else
  for (const [file, bytes] of Object.entries(await designFiles())) {
    await Bun.write(pathOf(file), bytes);
    console.log(`${file} (${Math.round(bytes.byteLength / 1024)} KB)`);
  }
