import * as screens from "@lydie/contract/screens";
import type { Found } from "@lydie/contract/screens";

import { findPorts } from "./find-pages";
import type { FindCore } from "./find-pages";

export type HostedSearch = Found;

export const searchHosted = (
  core: FindCore,
  text: string,
  signal: AbortSignal,
  onFound: (found: HostedSearch) => void,
  delayMs?: number,
): Promise<void> => screens.findPages(findPorts(core), text, signal, onFound, delayMs);
