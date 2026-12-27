import { STANDARD } from "@lydie/plume/testing/conformance";

import { runIn } from "../test/recordings";
import { installReplay } from "./replay-page";

installReplay(runIn(STANDARD));
