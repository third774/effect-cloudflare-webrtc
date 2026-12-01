import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/worker/index.ts" with { type: "cf-worker" };

export default defineConfig({
	accountId: "4ed030ab35405307ae83dd0522c118bb",
	worker: {
		name: "effect-calls",
		compatibilityDate: "2026-10-23",
		entrypoint,
		assets: {
			notFoundHandling: "single-page-application",
			runWorkerFirst: ["/api/*", "/partytracks/*"],
		},
		exports: {
			Room: exports.durableObject({ storage: "sqlite" }),
		},
		env: {
			SFU_APP_ID: bindings.secret(),
			SFU_APP_TOKEN: bindings.secret(),
		},
	},
});
