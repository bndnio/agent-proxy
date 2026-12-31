/**
 * The owner's own sign-in to the page. It uses the same GitHub app as agents' sign-ins, and shares
 * nothing else with them: it has its own state, and gives a cookie that only /panel ever gets.
 * What an agent has, a key or a token, is never looked at here.
 */
import type { Env } from "../env";
import { isOwner } from "../owner";
import { hash, random } from "../shared/crypto";
import { gitHubAddress, whoSignedIn } from "../shared/github-identity";
import { page } from "../shared/simple-page";
import { store } from "../store";

const SESSION = "__Secure-panel";
const START = "__Secure-panel-start";
/** Tells the page's returns from GitHub apart from agents' at the one callback address. */
const MARK = "panel.";
const ID = /^[A-Za-z0-9_-]{43}$/;

function cookie(request: Request, name: string): string | null {
	for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
		const [key, value = ""] = part.trim().split("=");
		if (key === name) return ID.test(value) ? value : null;
	}
	return null;
}
const set = (name: string, value: string, path: string, seconds: number, sameSite: "Strict" | "Lax") =>
	`${name}=${value}; Path=${path}; Max-Age=${seconds}; HttpOnly; Secure; SameSite=${sameSite}`;

/** True only for the owner, with a session of this page that hasn't ended. */
export async function isSignedIn(request: Request, env: Env): Promise<boolean> {
	const session = cookie(request, SESSION);
	return session !== null && isOwner(await store(env).session(await hash(session)));
}

export const askToSignIn = () =>
	page(
		"Agent proxy",
		'<p>This page is only for its owner.</p><form method="post" action="/panel/sign-in"><button>Continue with GitHub</button></form>',
		401,
	);

export async function startSignIn(request: Request, env: Env): Promise<Response> {
	const { origin } = new URL(request.url);
	if (request.headers.get("Origin") !== origin) return page("Refused", "<p>Start from the page itself.</p>", 403);
	if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) return page("Not set up yet", "<p>The GitHub sign-in values have not been added in Cloudflare.</p>", 503);
	if (!(await env.REGISTER_LIMITER.limit({ key: "panel" })).success) return page("Too many tries", "<p>Wait a minute.</p>", 429);
	const verifier = random();
	// The cookie stays in this browser, and GitHub only carries its fingerprint. Both have to come back together.
	const id = await store(env).hold(MARK + verifier);
	const to = await gitHubAddress(env, `${origin}/callback`, MARK + (await hash(id)), verifier);
	return new Response(null, { status: 303, headers: { Location: to, "Cache-Control": "no-store", "Set-Cookie": set(START, id, "/callback", 600, "Lax") } });
}

export const isPanelReturn = (url: URL) => url.pathname === "/callback" && url.searchParams.get("state")?.startsWith(MARK) === true;

export async function finishSignIn(request: Request, env: Env): Promise<Response> {
	const url = new URL(request.url);
	const headers = new Headers({ "Set-Cookie": set(START, "", "/callback", 0, "Lax") });
	const stopped = (why: string, status = 400) => page("Sign-in stopped", `<p>${why}</p><p><a href="/panel">Start again</a></p>`, status, headers);
	try {
		const id = cookie(request, START);
		const code = url.searchParams.get("code");
		if (request.method !== "GET" || !id || url.searchParams.get("state") !== MARK + (await hash(id))) return stopped("This sign-in is not valid or has expired.");
		const held = await store(env).take(id);
		if (!held?.startsWith(MARK) || !code) return stopped("This sign-in is not valid or has expired.");
		const githubId = await whoSignedIn(code, held.slice(MARK.length), `${url.origin}/callback`, env);
		if (!isOwner(githubId)) return stopped("This GitHub account can't use this page.", 403);
		headers.append("Set-Cookie", set(SESSION, await store(env).startSession(githubId), "/panel", 12 * 60 * 60, "Strict"));
		// Not a redirect: a strict cookie isn't sent when the trip began at another site, so this page starts a new one.
		return page("Signed in", '<meta http-equiv="refresh" content="0;url=/panel"><p><a href="/panel">Open the page</a></p>', 200, headers);
	} catch {
		console.error("panel sign-in failed");
		return stopped("Something went wrong.", 500);
	}
}

export async function endSession(request: Request, env: Env): Promise<string> {
	const session = cookie(request, SESSION);
	if (session) await store(env).endSession(await hash(session));
	return set(SESSION, "", "/panel", 0, "Strict");
}
