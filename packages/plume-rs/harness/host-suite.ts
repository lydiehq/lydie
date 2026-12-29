// Runs `host-suite.test.ts`, all of it but one test: that one has the JavaScript binding's own method
// changed under it to get a page that reading it writes to. `shared.test.ts` has such a page.
import { join } from "node:path";

const LEAST = 97;
const without = "a page that reading it changes opens read-only, as the check says";
const { exitCode, stderr } = Bun.spawnSync(
  [
    process.execPath,
    ...["test", "--timeout", "120000", "-t", `^(?!.*${without}).*$`],
    join(import.meta.dir, "host-suite.test.ts"),
  ],
  { stdout: "pipe", stderr: "pipe" },
);
const text = stderr.toString();
const count = (kind: string) => Number(new RegExp(`^ *(\\d+) ${kind}`, "m").exec(text)?.[1] ?? 0);
console.log(`the host's suite: ${count("pass")} passed, ${count("fail")} failed`);
const left = count("filtered out") + count("skip");
if (exitCode || count("pass") < LEAST || left !== 1) {
  console.error(text);
  if (left !== 1) console.error(`${left} tests were left out, not 1`);
  process.exit(1);
}
