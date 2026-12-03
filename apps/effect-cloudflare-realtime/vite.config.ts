import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [cloudflare()],
	server: {
		// The browser sends its spans to the trace viewer of `pnpm traces`
		// through this proxy, so it needs no cross-origin requests.
		proxy: {
			"/otlp": {
				target: "http://localhost:4318",
				rewrite: (path) => path.replace(/^\/otlp/, ""),
			},
		},
	},
});
