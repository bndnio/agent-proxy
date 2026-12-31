import { getOAuthApi } from "@cloudflare/workers-oauth-provider";
import { describe, expect, it, vi } from "vitest";
import { signOut } from "../../src/agents/sign-in";
import type { Env } from "../../src/env";
import { OWNER_GITHUB_ID } from "../../src/owner";
import { store } from "../../src/store";
import { accessToken, CALLBACK, challenge, cookies, env, mcp, ORIGIN, post, register, send, signInToGitHubReturn, VERIFIER } from "../helpers/claude";
import { internet, useFakeInternet } from "../helpers/internet";

vi.mock("../../src/services/solidtime/permissions", async (original) => (await import("../helpers/permissions")).switchedBy(await original(), (level) => level === "read"));
vi.mock("../../src/services/github/permissions", async (original) => (await import("../helpers/permissions")).switchedBy(await original(), () => false));
vi.mock("../../src/services/github_org/permissions", async (original) => (await import("../helpers/permissions")).switchedBy(await original(), () => false));

useFakeInternet();

describe("signing in as an agent", () => {
	it("refuses anyone who has not signed in and points Claude at the sign-in", async () => {
		const response = await send("/mcp", { method: "POST", body: "{}" });
		expect(response.status).toBe(401);
		expect(response.headers.get("WWW-Authenticate")).toContain(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`);
		expect((await (await send("/.well-known/oauth-protected-resource/mcp")).json()) as object).toMatchObject({
			resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN],
		});
		expect((await (await send("/.well-known/oauth-authorization-server")).json()) as object).toMatchObject({
			registration_endpoint: `${ORIGIN}/oauth/register`, code_challenge_methods_supported: ["S256"],
		});
		expect(internet.calls).toHaveLength(0);
	});

	it("refuses a made-up token", async () => {
		const response = await send("/mcp", { method: "POST", body: "{}", headers: { Authorization: "Bearer made:up:token" } });
		expect(response.status).toBe(401);
	});

	it("lets the owner in and never stores or asks for GitHub access", async () => {
		const { consent, github, back } = await signInToGitHubReturn();
		expect(consent.headers.get("X-Frame-Options")).toBe("DENY");
		expect(github.origin + github.pathname).toBe("https://github.com/login/oauth/authorize");
		expect(github.searchParams.has("scope")).toBe(false);
		expect(back.status).toBe(302);
		const stored = await env.OAUTH_KV.list();
		for (const { name } of stored.keys) expect((await env.OAUTH_KV.get(name)) ?? "").not.toContain("gh-token");
	});

	it("ties each sign-in to the connection the owner chose, and a new one starts with nothing", async () => {
		const one = await signInToGitHubReturn({ choice: "", name: "Second Claude" });
		expect(await one.asked!.text()).toContain("signing in again");
		const token = await accessToken({ choice: "", name: "Third Claude" });
		expect((await mcp(token, "tools/list")).tools).toEqual([]);
		const third = (await store(env).state()).connections.find((c) => c.name === "Third Claude")!;
		expect(third).toMatchObject({ kind: "signin", services: [], actions: [] });
		await store(env).apply({ type: "revoke", id: third.id }, null, { origin: "", host: "" });
		expect((await signInToGitHubReturn({ choice: third.id })).back.status).toBe(400);
		expect((await signInToGitHubReturn({ choice: "made-up" })).back.status).toBe(400);
	});

	it("keeps sign-ins from before connections existed, as Claude's", async () => {
		const oauth = getOAuthApi<Env>(
			{ apiRoute: "/mcp", apiHandler: { fetch: () => new Response() }, defaultHandler: { fetch: () => new Response() }, authorizeEndpoint: "/authorize", tokenEndpoint: "/oauth/token", resourceMetadata: { resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] } },
			env,
		);
		const { client_id } = (await (await register()).json()) as { client_id: string };
		// The way the first version of this proxy finished a sign-in.
		const { redirectTo } = await oauth.completeAuthorization({
			request: { responseType: "code", clientId: client_id, redirectUri: CALLBACK, scope: ["agent-proxy"], state: "s", codeChallenge: await challenge(), codeChallengeMethod: "S256", resource: `${ORIGIN}/mcp` },
			userId: String(OWNER_GITHUB_ID), metadata: {}, scope: ["agent-proxy"], props: { githubId: OWNER_GITHUB_ID },
		});
		const answer = await post("/oauth/token", { grant_type: "authorization_code", client_id, redirect_uri: CALLBACK, code_verifier: VERIFIER, code: new URL(redirectTo).searchParams.get("code")!, resource: `${ORIGIN}/mcp` });
		const { access_token } = (await answer.json()) as { access_token: string };
		expect((await mcp(access_token, "tools/list")).tools.length).toBeGreaterThan(5);

		// Signing out one connection ends its own sign-ins only.
		const other = await accessToken({ choice: "", name: "Other" });
		await signOut(env, "claude");
		expect((await send("/mcp", { method: "POST", body: "{}", headers: { Authorization: `Bearer ${access_token}` } })).status).toBe(401);
		expect((await mcp(other, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } })).serverInfo.name).toBe("agent-proxy");
	});

	it("finishes a sign-in only in the browser that started it, once", async () => {
		const { asked } = await signInToGitHubReturn();
		const cookie = cookies(asked!);
		expect((await post("/connect", { choice: "claude" }, { Cookie: cookie, Origin: ORIGIN })).status, "twice").toBe(400);
		expect((await post("/connect", { choice: "claude" }, { Origin: ORIGIN })).status, "no cookie").toBe(400);
		expect((await post("/connect", { choice: "claude" }, { Cookie: cookie, Origin: "https://evil.example" })).status, "another site").toBe(400);
	});

	it("refuses every other GitHub account", async () => {
		internet.githubId = OWNER_GITHUB_ID + 1;
		const { back } = await signInToGitHubReturn();
		expect(back.status).toBe(403);
		expect(back.headers.get("Location")).toBeNull();
	});

	it("refuses anything other than Claude", async () => {
		expect((await register("https://evil.example/callback")).status).toBe(400);
	});

	it("refuses a GitHub return that did not start in this browser", async () => {
		expect((await send("/callback?code=x&state=made-up")).status).toBe(400);
	});
});
