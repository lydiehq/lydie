// The recordings in this context: the contract's own harness (scripts/screens/harness.ts), seed, gates and
// clock included, over the host's SQLite. `build.ts` gives it `openNodeStore` and its folders from
// replay-store.ts.
import { serveScreen } from "@lydie/contract/screens";
import type { Harness, ScreenHost, Script, Step } from "@lydie/contract/screens";

import { contracts } from "../../../scripts/screens/contracts.ts";
import { openHarness } from "../../../scripts/screens/harness.ts";
import { addCalls } from "./calls.ts";
import { host } from "./host.ts";

let playing: { harness: Harness; served: ScreenHost } | null = null;
const now = () => {
  if (!playing) throw new Error("No recording is open");
  return playing;
};

addCalls({
  async replayOpen({ script }: { script: Omit<Script, "steps"> }) {
    const harness = await openHarness(script);
    const contract = contracts.find((each) => each.name === script.screen)!;
    const served = serveScreen(contract, harness.screen as never, (text) =>
      host.emit("screen 0", text),
    );
    playing = { harness, served };
  },
  async replayTell({ message }: { message: string }) {
    now().served.receive(message);
  },
  async replayAct({ step }: { step: Step }) {
    if (step.do === "dispatch") now().harness.screen.dispatch(step.action as never);
    else await now().harness.act(step);
  },
  // When nothing is on its way that is not held: the State, as the core has it.
  async replayQuiet() {
    await now().harness.quiet();
    return now().harness.screen.state;
  },
  async replayClose() {
    const { harness, served } = now();
    playing = null;
    served.close();
    await harness.close();
  },
});
