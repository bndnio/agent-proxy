import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { ALLOWED_REDIRECT_URIS } from "../permissions";
import { mcpHandler } from "./mcp";
import { isOwner, SCOPE, signIn } from "./sign-in";
import type { Env, SignedIn } from "./types";

/** Built once per address, because sign-ins are tied to the exact address that Claude connects to. */
const providers = new Map<string, OAuthProvider<Env>>();

function providerFor(origin: string): OAuthProvider<Env> {
	let provider = providers.get(origin);
	if (!provider) {
		provider = new OAuthProvider<Env>({
			apiRoute: "/mcp",
			apiHandler: {
				fetch(request, env, ctx) {
					// Checked again on every call, so changing the owner cuts off old sign-ins.
					if (!isOwner((ctx.props as SignedIn | undefined)?.githubId)) return new Response("Forbidden", { status: 403 });
					return mcpHandler(env as Env).fetch(request);
				},
			},
			defaultHandler: { fetch: (request, env) => signIn(request, env as never) },
			authorizeEndpoint: "/authorize",
			tokenEndpoint: "/oauth/token",
			clientRegistrationEndpoint: "/oauth/register",
			clientRegistrationCallback: ({ clientMetadata }) => {
				const uris = clientMetadata.redirect_uris;
				if (Array.isArray(uris) && uris.length > 0 && uris.every((uri) => ALLOWED_REDIRECT_URIS.includes(uri))) return;
				return { code: "invalid_redirect_uri", description: "This service only works with Claude." };
			},
			scopesSupported: [SCOPE],
			requiredScopes: [SCOPE],
			resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin], resource_name: "agent-proxy" },
			refreshTokenIdleTTL: 60 * 60 * 24 * 60, // sign in again after 60 days without use
			onError: () => {}, // the library's default logs details; keep them out of the logs
		});
		providers.set(origin, provider);
	}
	return provider;
}

export default {
	async fetch(request, env, ctx) {
		const url = new URL(request.url);
		if (url.pathname === "/oauth/register" && !(await env.REGISTER_LIMITER.limit({ key: "register" })).success) {
			return new Response("Too many requests", { status: 429 });
		}
		return providerFor(url.origin).fetch(request, env, ctx);
	},
} satisfies ExportedHandler<Env>;
