/** Where every request arrives. The owner's page and the agents have separate addresses, and separate sign-ins. */
import { agents } from "./agents";
import type { Env } from "./env";
import { isPanel, panel } from "./panel";

// Cloudflare finds the database by this name. See src/store.
export { Control } from "./store";

export default {
	async fetch(request, env, ctx) {
		return isPanel(new URL(request.url)) ? panel(request, env) : agents(request, env, ctx);
	},
} satisfies ExportedHandler<Env>;
