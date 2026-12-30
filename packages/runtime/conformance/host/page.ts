import { runHostSuite } from "./index.ts";

const results = await runHostSuite(globalThis, location.origin);
const failed = results.filter(({ detail }) => detail !== null);
document.querySelector("#results")!.textContent = [
  `${results.length - failed.length} of ${results.length}`,
  ...failed.map(({ global, name, detail }) => `${global}: ${name}\n    ${detail}`),
].join("\n");
document.title = failed.length === 0 ? "Passed" : "Failed";
