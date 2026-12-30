// `bun test` ends without the process's "exit".
import { afterAll } from "bun:test";

import { clear } from "./temporary";

afterAll(clear);
