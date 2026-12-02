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
			// Rooms used to run on their own class. They now run as cluster
			// entities, and the old rooms' state is not kept.
			Room: exports.durableObject({ state: "deleted" }),
			// The Effect Cluster classes. Rooms are entities on `ClusterEntity`.
			ClusterEntity: exports.durableObject({ storage: "sqlite" }),
			ClusterWorkflow: exports.durableObject({ storage: "sqlite" }),
			ClusterDurableQueue: exports.durableObject({ storage: "sqlite" }),
			ClusterSingleton: exports.durableObject({ storage: "sqlite" }),
		},
		env: {
			SFU_APP_ID: bindings.secret(),
			SFU_APP_TOKEN: bindings.secret(),
		},
	},
});
