/** What Cloudflare gives this Worker. wrangler.jsonc sets up the storage, and the owner adds the secrets in Cloudflare. */
import type { Control } from "./store";

export interface Env {
	OAUTH_KV: KVNamespace;
	REGISTER_LIMITER: RateLimit;
	/** Who may connect, what each may do, and the activity. See src/store. */
	CONTROL: DurableObjectNamespace<Control>;
	/** Lets the owner add a passkey to the page. Each code works once. */
	PANEL_SETUP_CODE?: string;
	GITHUB_CLIENT_ID?: string;
	GITHUB_CLIENT_SECRET?: string;
	// Each service's key is a Cloudflare secret too, under the name its index.ts gives in `secret`.
}
