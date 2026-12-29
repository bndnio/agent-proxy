import { OAuthProvider, type OAuthProviderOptions } from "@cloudflare/workers-oauth-provider";
import { ALLOWED_REDIRECT_URIS } from "../permissions";
import { Control, control, FIRST, KEY_FORM } from "./control";
import { mcpHandler, noteRefusals } from "./mcp";
import { isPanel, panel } from "./panel";
import { isOwner, SCOPE, signIn } from "./sign-in";
import type { Env, KeyHolder, SignedIn } from "./types";
import { hash } from "./webauthn";

export { Control };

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

/** Which connection a request comes from. The owner is checked again on every call, so changing the owner cuts off old sign-ins. */
function connectionOf(props: SignedIn | KeyHolder | undefined): string | null {
	if (props && "byKey" in props) return props.byKey === true ? props.connection : null;
	return isOwner(props?.githubId) ? (props!.connection ?? FIRST) : null;
}

const optionsFor = (origin: string): OAuthProviderOptions<Env> => ({
	apiRoute: "/mcp",
	apiHandler: {
		async fetch(request, anyEnv, ctx) {
			const env = anyEnv as Env;
			const id = connectionOf(ctx.props as SignedIn | KeyHolder | undefined);
			if (id === null) return new Response("Forbidden", { status: 403 });
			const opened = await control(env).open(id);
			if (!opened) return new Response("This connection was revoked or has ended.", { status: 401 });

			const access = { apps: new Set(opened.apps), actions: new Set(opened.actions) };
			const record = (action: string, outcome: Parameters<Control["record"]>[2]) => ctx.waitUntil(control(env).record(id, action, outcome));
			if (request.method !== "POST") return mcpHandler(env, access, record).fetch(request);
			const body = await request.text();
			noteRefusals(body, access, record);
			return mcpHandler(env, access, record).fetch(new Request(request.url, { method: "POST", headers: request.headers, body }));
		},
	},
	// Agents that don't sign in send a key of their own. Only its fingerprint is known here.
	resolveExternalToken: async ({ token, env }) => {
		if (!KEY_FORM.test(token)) return null;
		const connection = await control(env).holder(await hash(token));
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

export default {
	async fetch(request, env, ctx) {
		const url = new URL(request.url);
		// The owner's page has a sign-in of its own. Nothing for agents handles these addresses.
		if (isPanel(url)) return panel(request, env);
		if (url.pathname === "/oauth/register" && !(await env.REGISTER_LIMITER.limit({ key: "register" })).success) {
			return new Response("Too many requests", { status: 429 });
		}
		return providerFor(url.origin).fetch(request, env, ctx);
	},
} satisfies ExportedHandler<Env>;
