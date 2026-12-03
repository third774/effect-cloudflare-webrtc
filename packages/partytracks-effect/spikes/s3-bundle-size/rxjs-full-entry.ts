// partytracks@0.0.56: the full client entry point.
import * as client from "../../../partytracks/src/client/index";
(globalThis as Record<string, unknown>).partytracks = client;
