/** Does what Claude and a browser do: signs in, and calls tools. */
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env as testEnv } from "cloudflare:workers";
import { expect } from "vitest";
import type { Env } from "../../src/env";
import worker from "../../src/index";

export const env = testEnv as unknown as Env;
export const ORIGIN = "https://agent-proxy.example.workers.dev";
export const CALLBACK = "https://claude.ai/api/mcp/auth_callback";

export async function send(path: string, init?: RequestInit): Promise<Response> {
	const ctx = createExecutionContext();
	const response = await worker.fetch(new Request(new URL(path, ORIGIN), { redirect: "manual", ...init }) as never, env, ctx);
	await waitOnExecutionContext(ctx);
	return response;
}
export const post = (path: string, body: Record<string, string>, headers: Record<string, string> = {}) =>
	send(path, { method: "POST", body: new URLSearchParams(body), headers });
export const cookies = (response: Response) => response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

export const register = (redirect = CALLBACK) =>
	send("/oauth/register", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ client_name: "Claude", redirect_uris: [redirect], token_endpoint_auth_method: "none" }),
	});

export const VERIFIER = "a".repeat(64);
export async function challenge() {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(VERIFIER));
	return btoa(String.fromCharCode(...new Uint8Array(digest))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** Walks the same steps as Claude and a browser, up to GitHub's return. */
export async function signInToGitHubReturn(choose: Record<string, string> = { choice: "claude" }) {
	const { client_id } = (await (await register()).json()) as { client_id: string };
	const query = new URLSearchParams({
		response_type: "code", client_id, redirect_uri: CALLBACK, state: "claude-state", scope: "agent-proxy",
		code_challenge: await challenge(), code_challenge_method: "S256", resource: `${ORIGIN}/mcp`,
	});
	const consent = await send(`/authorize?${query}`);
	const handle = (await consent.text()).match(/name="handle" value="([^"]+)"/)![1]!;
	const toGitHub = await post("/authorize", { handle, decision: "approve" }, { Cookie: cookies(consent) });
	const github = new URL(toGitHub.headers.get("Location")!);
	const asked = await send(`/callback?code=gh-code&state=${encodeURIComponent(github.searchParams.get("state")!)}`, {
		headers: { Cookie: cookies(toGitHub) },
	});
	if (asked.status !== 200) return { client_id, consent, github, back: asked };
	expect(asked.headers.get("Location")).toBeNull();
	expect(asked.headers.get("Set-Cookie")).toContain("SameSite=Strict");
	const back = await post("/connect", choose, { Cookie: cookies(asked), Origin: ORIGIN });
	return { client_id, consent, github, back, asked };
}

export async function accessToken(choose?: Record<string, string>): Promise<string> {
	const { client_id, back } = await signInToGitHubReturn(choose);
	const returned = new URL(back.headers.get("Location")!);
	expect(returned.origin + returned.pathname).toBe(CALLBACK);
	expect(returned.searchParams.get("state")).toBe("claude-state");
	const answer = await post("/oauth/token", {
		grant_type: "authorization_code", client_id, redirect_uri: CALLBACK, code_verifier: VERIFIER,
		code: returned.searchParams.get("code")!, resource: `${ORIGIN}/mcp`,
	});
	const body = (await answer.json()) as { access_token: string; refresh_token: string };
	expect(body.refresh_token).toBeTruthy();
	return body.access_token;
}

export async function mcp(token: string, method: string, params: unknown = {}): Promise<any> {
	const response = await send("/mcp", {
		method: "POST",
		headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
	const text = await response.text();
	expect(response.status, text).toBe(200);
	return JSON.parse(text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))!.slice(5)).result;
}
