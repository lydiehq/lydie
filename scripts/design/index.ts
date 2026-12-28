// bun run design: writes the icon font and the covers' colours for the native apps, from the web's.
import { designFiles, pathOf } from "./outputs.ts";

for (const [file, bytes] of Object.entries(await designFiles())) {
  await Bun.write(pathOf(file), bytes);
  console.log(`${file} (${Math.round(bytes.byteLength / 1024)} KB)`);
}
