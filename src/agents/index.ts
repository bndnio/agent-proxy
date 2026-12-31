/**
 * How agents connect: the addresses for signing in, and /mcp, where every call arrives.
 * Claude signs in (sign-in.ts). Any other agent sends a key from the owner's page.
 */
import { OAuthProvider, type OAuthProviderOptions } from "@cloudflare/workers-oauth-provider";
import type { Env } from "../env";
import { ALLOWED_REDIRECT_URIS } from "../owner";
import { hash } from "../shared/crypto";
import { type Control, KEY_FORM, store } from "../store";
import { mcpHandler, noteRefusals } from "./mcp";
import { SCOPE, signIn } from "./sign-in";
import { connectionOf, type KeyHolder, type SignedIn } from "./who";

export async function agents(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
	const url = new URL(request.url);
	if (url.pathname === "/oauth/register" && !(await env.REGISTER_LIMITER.limit({ key: "register" })).success) {
		return new Response("Too many requests", { status: 429 });
	}
	return providerFor(url.origin).fetch(request, env, ctx);
}

/** Built once per address, because sign-ins are tied to the exact address that Claude connects to. */
const providers = new Map<string, OAuthProvider<Env>>();

function providerFor(origin: string): OAuthProvider<Env> {
	let provider = providers.get(origin);
	if (!provider) {
		provider = new OAuthProvider<Env>(optionsFor(origin));
		providers.set(origin, provider);
	}
	return provider;
}

const optionsFor = (origin: string): OAuthProviderOptions<Env> => ({
	apiRoute: "/mcp",
	apiHandler: {
		async fetch(request, anyEnv, ctx) {
			const env = anyEnv as Env;
			const id = connectionOf(ctx.props as SignedIn | KeyHolder | undefined);
			if (id === null) return new Response("Forbidden", { status: 403 });
			const opened = await store(env).open(id);
			if (!opened) return new Response("This connection was revoked or has ended.", { status: 401 });

			const access = { services: new Set(opened.services), actions: new Set(opened.actions) };
			const record = (action: string, outcome: Parameters<Control["record"]>[2]) => ctx.waitUntil(store(env).record(id, action, outcome));
			if (request.method !== "POST") return mcpHandler(env, access, record).fetch(request);
			const body = await request.text();
			noteRefusals(body, access, record);
			return mcpHandler(env, access, record).fetch(new Request(request.url, { method: "POST", headers: request.headers, body }));
		},
	},
	// Agents that don't sign in send a key of their own. Only its fingerprint is known here.
	resolveExternalToken: async ({ token, env }) => {
		if (!KEY_FORM.test(token)) return null;
		const connection = await store(env).holder(await hash(token));
		return connection === null ? null : { props: { connection, byKey: true } satisfies KeyHolder, audience: `${origin}/mcp` };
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
