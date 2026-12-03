import { makeRuntime } from "./core";
(globalThis as Record<string, unknown>).partytracks = makeRuntime();
