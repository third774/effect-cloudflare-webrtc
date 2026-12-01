import { defineConfig } from "vitest/config";

// Tests run in Node without the Cloudflare plugin. Only pure modules have
// tests.
export default defineConfig({
	test: {
		include: ["src/**/*.test.ts"],
	},
});
