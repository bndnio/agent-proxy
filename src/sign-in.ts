/** The sign-in pages. They admit one GitHub account and hand the result back to Claude only. */
import { authorizationErrorRedirect, AuthorizationError, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { ALLOWED_REDIRECT_URIS, OWNER_GITHUB_ID } from "../permissions";
import type { Env, SignedIn } from "./types";

export const SCOPE = "agent-proxy";

export async function signIn(request: Request, env: Env & { OAUTH_PROVIDER: OAuthHelpers }): Promise<Response> {
	const { pathname } = new URL(request.url);
	const route = `${request.method} ${pathname}`;
	try {
		if (route === "GET /") return page("agent-proxy", "<p>This is a private service.</p>");
		if (route !== "GET /authorize" && route !== "POST /authorize" && route !== "GET /callback") {
			return new Response("Not found", { status: 404 });
		}
		if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
			return page("Not set up yet", "<p>The GitHub sign-in values have not been added in Cloudflare.</p>", 503);
		}
		if (route === "GET /authorize") return await askConsent(request, env.OAUTH_PROVIDER);
		if (route === "POST /authorize") return await sendToGitHub(request, env, env.OAUTH_PROVIDER);
		return await finish(request, env, env.OAUTH_PROVIDER);
	} catch (error) {
		if (error instanceof AuthorizationError) {
			// Never redirect on an error: say what happened here instead.
			return page("Sign-in stopped", "<p>This sign-in is not valid or has expired. Start again from Claude.</p>", 400);
		}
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
		`<p>Claude gets only what permissions.ts allows. The result goes to <strong>${escape(new URL(authRequest.redirectUri).host)}</strong>.</p>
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
	const github = new URL("https://github.com/login/oauth/authorize");
	github.search = new URLSearchParams({
		client_id: env.GITHUB_CLIENT_ID!.trim(),
		redirect_uri: new URL("/callback", request.url).href,
		state,
		code_challenge: await sha256(verifier),
		code_challenge_method: "S256",
		allow_signup: "false",
		// No scope: GitHub then shares public profile information only.
	}).toString();
	headers.set("Location", github.href);
	return new Response(null, { status: 302, headers });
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
	const { redirectTo } = await oauth.completeAuthorization({
		request: original,
		userId: String(githubId),
		metadata: {},
		scope: [SCOPE],
		props: { githubId } satisfies SignedIn,
	});
	headers.set("Location", redirectTo);
	return new Response(null, { status: 302, headers });
}

export function isOwner(githubId: unknown, owner: number = OWNER_GITHUB_ID): boolean {
	return Number.isSafeInteger(owner) && owner > 0 && githubId === owner;
}

/** Asks GitHub who signed in, then drops GitHub's token. It is not stored. */
async function whoSignedIn(code: string, verifier: string, redirectUri: string, env: Env): Promise<number> {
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

function page(title: string, body: string, status = 200, headers = new Headers()): Response {
	headers.set("Content-Type", "text/html; charset=utf-8");
	headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
	headers.set("X-Frame-Options", "DENY");
	headers.set("Referrer-Policy", "no-referrer");
	headers.set("Cache-Control", "no-store");
	return new Response(
		`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>:root{color-scheme:light dark}body{font:17px/1.5 system-ui;max-width:30rem;margin:15vh auto 0;padding:0 1.25rem}button{font:inherit;padding:.7rem 1.1rem;border-radius:.6rem;border:1px solid currentColor;background:CanvasText;color:Canvas}.quiet{background:none;color:inherit}</style>
<h1>${title}</h1>${body}</html>`,
		{ status, headers },
	);
}
