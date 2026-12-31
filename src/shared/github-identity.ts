/**
 * Asks GitHub who someone is. Agents' sign-ins and the page's both use it, with the same GitHub app.
 * It says who they are, and nothing about what they may do: that is in owner.ts.
 */
import type { Env } from "../env";
import { hash } from "./crypto";

/** Where GitHub asks who you are. */
export async function gitHubAddress(env: Env, redirectUri: string, state: string, verifier: string): Promise<string> {
	const github = new URL("https://github.com/login/oauth/authorize");
	github.search = new URLSearchParams({
		client_id: env.GITHUB_CLIENT_ID!.trim(),
		redirect_uri: redirectUri,
		state,
		code_challenge: await hash(verifier),
		code_challenge_method: "S256",
		allow_signup: "false",
		// No scope: GitHub then shares public profile information only.
	}).toString();
	return github.href;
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
