// The order matters: yjs and lib0 read the globals as they load.
import "./globals";

export { createCollabHost } from "./collab-host";
export type { LockCode, YjsCheck, YjsConfig, YjsOutput, YjsState } from "./collab-host";
