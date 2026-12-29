/** The sign-in pages. They admit one GitHub account and hand the result back to Claude only. */
import { authorizationErrorRedirect, AuthorizationError, getOAuthApi, type AuthRequest, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { ALLOWED_REDIRECT_URIS, OWNER_GITHUB_ID } from "../permissions";
import { control, FIRST } from "./control";
import { type Env, SafeError, type SignedIn } from "./types";

export const SCOPE = "agent-proxy";

export async function signIn(request: Request, env: Env & { OAUTH_PROVIDER: OAuthHelpers }): Promise<Response> {
	const { pathname } = new URL(request.url);
	const route = `${request.method} ${pathname}`;
	try {
		if (route === "GET /") return page("agent-proxy", "<p>This is a private service.</p>");
		if (route !== "GET /authorize" && route !== "POST /authorize" && route !== "GET /callback" && route !== "POST /connect") {
			return new Response("Not found", { status: 404 });
		}
		if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
			return page("Not set up yet", "<p>The GitHub sign-in values have not been added in Cloudflare.</p>", 503);
		}
		if (route === "GET /authorize") return await askConsent(request, env.OAUTH_PROVIDER);
		if (route === "POST /authorize") return await sendToGitHub(request, env, env.OAUTH_PROVIDER);
		if (route === "POST /connect") return await connect(request, env, env.OAUTH_PROVIDER);
		return await finish(request, env, env.OAUTH_PROVIDER);
	} catch (error) {
		if (error instanceof AuthorizationError) {
			// Never redirect on an error: say what happened here instead.
			return page("Sign-in stopped", "<p>This sign-in is not valid or has expired. Start again from Claude.</p>", 400);
		}
		if (error instanceof SafeError) return page("Sign-in stopped", `<p>${escape(error.message)} Start again from Claude.</p>`, 400);
		console.error("sign-in failed");
		return page("Sign-in failed", "<p>Something went wrong. Start again from Claude.</p>", 500);
	}
}

async function askConsent(request: Request, oauth: OAuthHelpers): Promise<Response> {
	const authRequest = await oauth.parseAuthRequest(request);
	if (!ALLOWED_REDIRECT_URIS.includes(authRequest.redirectUri)) {
		return page("Not allowed", "<p>This service only works with Claude.</p>", 403);
	}
	const consent = await oauth.beginConsent(authRequest);
	return page(
		"Let Claude use agent-proxy?",
		`<p>Claude gets only what you allow it. The result goes to <strong>${escape(new URL(authRequest.redirectUri).host)}</strong>.</p>
<p>Continue only if you just pressed Connect in Claude yourself.</p>
<form method="post"><input type="hidden" name="handle" value="${escape(consent.handle)}">
<button name="decision" value="approve">Continue with GitHub</button> <button name="decision" value="deny" class="quiet">Cancel</button></form>`,
		200,
		consent.headers,
	);
}

async function sendToGitHub(request: Request, env: Env, oauth: OAuthHelpers): Promise<Response> {
	const form = await request.formData();
	const handle = String(form.get("handle") ?? "");
	if (form.get("decision") !== "approve") {
		const denied = await oauth.denyConsent(request, handle);
		denied.headers.set("Location", denied.redirectTo);
		return new Response(null, { status: 302, headers: denied.headers });
	}
	const approved = await oauth.approveConsent(request, handle, { scope: [SCOPE] });
	const verifier = crypto.randomUUID() + crypto.randomUUID();
	const { state, headers } = await oauth.beginUpstream(approved.request, { data: { verifier }, headers: approved.headers });
	headers.set("Location", await gitHubAddress(env, new URL("/callback", request.url).href, state, verifier));
	return new Response(null, { status: 302, headers });
}

/** Where GitHub asks who you are. */
export async function gitHubAddress(env: Env, redirectUri: string, state: string, verifier: string): Promise<string> {
	const github = new URL("https://github.com/login/oauth/authorize");
	github.search = new URLSearchParams({
		client_id: env.GITHUB_CLIENT_ID!.trim(),
		redirect_uri: redirectUri,
		state,
		code_challenge: await sha256(verifier),
		code_challenge_method: "S256",
		allow_signup: "false",
		// No scope: GitHub then shares public profile information only.
	}).toString();
	return github.href;
}

async function finish(request: Request, env: Env, oauth: OAuthHelpers): Promise<Response> {
	const { request: original, data, headers } = await oauth.finishUpstream<{ verifier: string }>(request);
	const params = new URL(request.url).searchParams;
	const code = params.get("code");
	if (params.has("error") || !code) {
		headers.set("Location", authorizationErrorRedirect(original, "access_denied"));
		return new Response(null, { status: 302, headers });
	}

	const githubId = await whoSignedIn(code, data.verifier, new URL("/callback", request.url).href, env);
	if (!isOwner(githubId)) {
		return page(
			"Not allowed",
			`<p>This GitHub account can't use this service.</p><p>Its GitHub number is ${githubId}.</p>`,
			403,
			headers,
		);
	}
	// The owner says which connection this is. Until then nothing is granted.
	const choices = await control(env).signInChoices();
	const id = await control(env).hold(JSON.stringify(original));
	headers.append("Set-Cookie", `${WAITING}=${id}; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Strict`);
	return page(
		"Which connection is this?",
		`<form method="post" action="/connect">
${choices.map((choice, i) => `<label><input type="radio" name="choice" value="${escape(choice.id)}"${i === 0 ? " checked" : ""}> ${escape(choice.name)}, signing in again<small>Keeps the access it has now</small></label>`).join("\n")}
<label><input type="radio" name="choice" value=""${choices.length === 0 ? " checked" : ""}> A new connection<small>Starts with nothing switched on</small></label>
<label class="name">Name, if it's new<input name="name" maxlength="40" value="Claude" autocomplete="off"></label>
<button>Finish</button></form>`,
		200,
		headers,
	);
}

const WAITING = "__Host-connect";

async function connect(request: Request, env: Env, oauth: OAuthHelpers): Promise<Response> {
	const url = new URL(request.url);
	const id = (request.headers.get("Cookie") ?? "").match(new RegExp(`(?:^|;\\s*)${WAITING}=([A-Za-z0-9_-]{43})(?:;|$)`))?.[1];
	const waiting = request.headers.get("Origin") === url.origin && id ? await control(env).take(id) : null;
	if (!waiting) return page("Sign-in stopped", "<p>This sign-in is not valid or has expired. Start again from Claude.</p>", 400);

	const form = await request.formData();
	const choice = String(form.get("choice") ?? "");
	const name = String(form.get("name") ?? "").trim();
	if (!choice && (name.length < 1 || name.length > 40)) throw new SafeError("A new connection needs a name of up to 40 letters.");
	const connection = await control(env).signedIn(choice ? { id: choice } : { name });
	if (!connection) throw new SafeError("That connection isn't active any more.");
	const { redirectTo } = await oauth.completeAuthorization({
		request: JSON.parse(waiting) as AuthRequest,
		userId: String(OWNER_GITHUB_ID),
		metadata: { connection },
		scope: [SCOPE],
		props: { githubId: OWNER_GITHUB_ID, connection } satisfies SignedIn,
	});
	return new Response(null, {
		status: 302,
		headers: { Location: redirectTo, "Cache-Control": "no-store", "Set-Cookie": `${WAITING}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict` },
	});
}

/** Ends every sign-in of a revoked connection. It is refused already, so this only makes Claude show as signed out. */
export async function signOut(env: Env, connection: string): Promise<void> {
	const unused = { fetch: () => new Response(null, { status: 404 }) };
	const oauth = getOAuthApi<Env>(
		{
			apiRoute: "/mcp", apiHandler: unused, defaultHandler: unused, authorizeEndpoint: "/authorize", tokenEndpoint: "/oauth/token",
			resourceMetadata: { resource: "https://unused.invalid/mcp", authorization_servers: ["https://unused.invalid"] },
		},
		env,
	);
	const userId = String(OWNER_GITHUB_ID);
	for (let cursor: string | undefined; ; ) {
		const { items, cursor: next } = await oauth.listUserGrants(userId, { cursor });
		for (const grant of items) if ((grant.metadata?.connection ?? FIRST) === connection) await oauth.revokeGrant(grant.id, userId);
		if (!next) return;
		cursor = next;
	}
}

export function isOwner(githubId: unknown, owner: number = OWNER_GITHUB_ID): boolean {
	return Number.isSafeInteger(owner) && owner > 0 && githubId === owner;
}

/** Asks GitHub who signed in, then drops GitHub's token. It is not stored. */
export async function whoSignedIn(code: string, verifier: string, redirectUri: string, env: Env): Promise<number> {
	const exchange = await fetch("https://github.com/login/oauth/access_token", {
		method: "POST",
		headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			client_id: env.GITHUB_CLIENT_ID!.trim(),
			client_secret: env.GITHUB_CLIENT_SECRET!.trim(),
			code,
			redirect_uri: redirectUri,
			code_verifier: verifier,
		}),
	});
	const { access_token } = (await exchange.json()) as { access_token?: string };
	if (!access_token) throw new Error("GitHub gave no token");
	const answer = await fetch("https://api.github.com/user", {
		headers: { Authorization: `Bearer ${access_token}`, Accept: "application/vnd.github+json", "User-Agent": "agent-proxy" },
	});
	const user = (await answer.json()) as { id?: number };
	if (!answer.ok || typeof user.id !== "number") throw new Error("GitHub gave no user");
	return user.id;
}

async function sha256(text: string): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
	return btoa(String.fromCharCode(...digest)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

export function page(title: string, body: string, status = 200, headers = new Headers()): Response {
	headers.set("Content-Type", "text/html; charset=utf-8");
	headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
	headers.set("X-Frame-Options", "DENY");
	headers.set("Referrer-Policy", "same-origin"); // "no-referrer" would hide which page a form was sent from
	headers.set("Cache-Control", "no-store");
	return new Response(
		`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>:root{color-scheme:light dark}body{font:17px/1.5 system-ui;max-width:30rem;margin:15vh auto 0;padding:0 1.25rem}button{font:inherit;padding:.7rem 1.1rem;border-radius:.6rem;border:1px solid currentColor;background:CanvasText;color:Canvas}.quiet{background:none;color:inherit}label{display:block;margin:0 0 1rem}small{display:block;margin-left:1.6rem;opacity:.75}input[name=name]{display:block;font:inherit;width:100%;box-sizing:border-box;padding:.5rem;margin-top:.3rem}</style>
<h1>${title}</h1>${body}</html>`,
		{ status, headers },
	);
}
