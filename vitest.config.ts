import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [
		cloudflareTest({
			wrangler: { configPath: "./wrangler.jsonc" },
			miniflare: {
				// Made-up values. The real ones exist only in Cloudflare.
				bindings: { SOLIDTIME_API_TOKEN: "test-solidtime-key", GITHUB_CLIENT_ID: "test-client", GITHUB_CLIENT_SECRET: "test-secret" },
			},
		}),
	],
});
