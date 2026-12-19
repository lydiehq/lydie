import { createHost } from "../src/host";

(globalThis as { Plume?: unknown }).Plume = createHost();
