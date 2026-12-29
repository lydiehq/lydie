import { createHost } from "@lydie/plume";

(globalThis as { Plume?: unknown }).Plume = createHost();
