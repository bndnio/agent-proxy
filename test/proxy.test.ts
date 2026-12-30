import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env as testEnv } from "cloudflare:workers";
import { getOAuthApi } from "@cloudflare/workers-oauth-provider";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Permissions } from "../permissions";
import { APPS } from "../src/apps";
import { github, githubOrg } from "../src/apps/github";
import { solidtime } from "../src/apps/solidtime";
import { control } from "../src/control";
import { runOperation as runGated } from "../src/gate";
import worker from "../src/index";
import { signOut } from "../src/sign-in";
import { type Access, type AppModule, type Env, type Level, LEVELS } from "../src/types";
import permissionsFile from "../permissions.ts?raw";

const env = testEnv as unknown as Env;
const OWNER = 4242;
vi.mock("../permissions", async (original) => {
	const real = await original<typeof import("../permissions")>();
	const all = (switches: object, value: boolean) => Object.fromEntries(Object.keys(switches).map((name) => [name, value]));
	return {
		...real,
		OWNER_GITHUB_ID: 4242,
		PERMISSIONS: {
			solidtime: {
				enabled: true,
				actions: Object.fromEntries(
					Object.entries(real.PERMISSIONS.solidtime.actions).map(([area, levels]) => [
						area, Object.fromEntries(Object.entries(levels).map(([level, switches]) => [level, all(switches, level === "read")])),
					]),
				),
				settings: { organization: "" },
			},
		},
	};
});

const ORIGIN = "https://agent-proxy.example.workers.dev";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const KEY = "test-solidtime-key";
const ORG = "11111111-1111-4111-8111-111111111111";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const ENTRY = "33333333-3333-4333-8333-333333333333";
const PERIOD = { start: "2026-12-14T08:00:00Z", end: "2026-12-28T08:00:00Z" };
const API = "https://app.solidtime.io/api/v1";

let calls: { method: string; url: URL; headers: Headers; body: string; redirect: string }[];
let answers: Record<string, () => Response | Promise<Response>>;
let githubId: number;

const KEYS = { SOLIDTIME_API_TOKEN: KEY } as unknown as Env;
/** Permissions for one app with these switches, each under its own area and level unless said otherwise. */
const only = (app: AppModule, switches: Record<string, unknown>, more: Partial<Permissions[string]> = {}): Permissions => {
	const actions: Record<string, any> = {};
	for (const [name, value] of Object.entries(switches)) {
		const { area, level } = app.operations[name]!;
		((actions[area!] ??= {})[level] ??= {})[name] = value;
	}
	return { [app.id]: { enabled: true, actions, settings: {}, ...more } };
};
const allow = (...names: string[]) => only(solidtime, Object.fromEntries(names.map((name) => [name, true])));
const everything = (app: AppModule) => only(app, Object.fromEntries(Object.keys(app.operations).map((name) => [name, true])));
const runOperation = (name: string, args: unknown, keys: Env = KEYS, permissions?: Permissions, app: AppModule = solidtime) =>
	runGated(app, name, args, keys, all, permissions);
/** A connection with everything switched on, so that permissions.ts is what decides. */
const all: Access = { apps: new Set(APPS.map((app) => app.id).concat("other")), actions: { has: () => true } as unknown as ReadonlySet<string> };
/** What a reading operation may use: GET, or fixed questions where the app needs them. */
const readOnly = (app: AppModule) => (app.readQueries ? /^(GET \/|POST \/graphql$)/ : /^GET \//);
const solidtimeCalls = () => calls.filter((c) => c.url.host === "app.solidtime.io");

beforeEach(() => {
	calls = [];
	githubId = OWNER;
	answers = {
		[`GET ${API}/users/me/memberships`]: () =>
			Response.json({ data: [{ id: MEMBER, role: "owner", organization: { id: ORG, name: "Test Org", currency: "CAD" } }] }),
		"POST https://github.com/login/oauth/access_token": () => Response.json({ access_token: "gh-token" }),
		"GET https://api.github.com/user": () => Response.json({ id: githubId, login: "someone" }),
	};
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input as RequestInfo, init);
		const url = new URL(request.url);
		calls.push({ method: request.method, url, headers: request.headers, body: await request.text(), redirect: request.redirect });
		const answer = answers[`${request.method} ${url.origin}${url.pathname}`];
		return answer ? answer() : new Response("unexpected call", { status: 599 });
	});
});
afterEach(() => vi.unstubAllGlobals());

async function send(path: string, init?: RequestInit): Promise<Response> {
	const ctx = createExecutionContext();
	const response = await worker.fetch(new Request(new URL(path, ORIGIN), { redirect: "manual", ...init }) as never, env, ctx);
	await waitOnExecutionContext(ctx);
	return response;
}
const post = (path: string, body: Record<string, string>, headers: Record<string, string> = {}) =>
	send(path, { method: "POST", body: new URLSearchParams(body), headers });
const cookies = (response: Response) => response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

const register = (redirect = CALLBACK) =>
	send("/oauth/register", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ client_name: "Claude", redirect_uris: [redirect], token_endpoint_auth_method: "none" }),
	});

const VERIFIER = "a".repeat(64);
async function challenge() {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(VERIFIER));
	return btoa(String.fromCharCode(...new Uint8Array(digest))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** Walks the same steps as Claude and a browser, up to GitHub's return. */
async function signInToGitHubReturn(choose: Record<string, string> = { choice: "claude" }) {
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

async function accessToken(choose?: Record<string, string>): Promise<string> {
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

async function mcp(token: string, method: string, params: unknown = {}): Promise<any> {
	const response = await send("/mcp", {
		method: "POST",
		headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
	const text = await response.text();
	expect(response.status, text).toBe(200);
	return JSON.parse(text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))!.slice(5)).result;
}

describe("sign-in", () => {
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
		expect(calls).toHaveLength(0);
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
		const third = (await control(env).state()).connections.find((c) => c.name === "Third Claude")!;
		expect(third).toMatchObject({ kind: "signin", apps: [], actions: [] });
		await control(env).apply({ type: "revoke", id: third.id }, null, { origin: "", host: "" });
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
			userId: String(OWNER), metadata: {}, scope: ["agent-proxy"], props: { githubId: OWNER },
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
		githubId = 9999;
		const { back } = await signInToGitHubReturn();
		expect(back.status).toBe(403);
		expect(back.headers.get("Location")).toBeNull();
	});

	it("refuses apps other than Claude", async () => {
		expect((await register("https://evil.example/callback")).status).toBe(400);
	});

	it("refuses a GitHub return that did not start in this browser", async () => {
		expect((await send("/callback?code=x&state=made-up")).status).toBe(400);
	});
});

describe("what Claude can do", () => {
	it("connects, sees only what is allowed, and runs one of them", async () => {
		const token = await accessToken();
		const hello = await mcp(token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
		expect(hello.serverInfo.name).toBe("agent-proxy");
		const { tools } = await mcp(token, "tools/list");
		expect(tools.map((t: any) => t.name).sort()).toEqual(
			Object.entries(solidtime.operations).filter(([, o]) => o.level === "read").map(([n]) => `solidtime_${n}`).sort(),
		);
		expect(tools.every((t: any) => t.annotations.readOnlyHint === true)).toBe(true);
		expect(hello.instructions).toContain("switched the rest off");

		answers[`GET ${API}/organizations/${ORG}/time-entries`] = () =>
			Response.json({ data: [{ id: ENTRY, duration: 3600, user_id: "hidden", organization_id: "hidden" }], meta: { total: 1 } });
		const result = await mcp(token, "tools/call", { name: "solidtime_list_time_entries", arguments: PERIOD });
		expect(result.isError).toBeFalsy();
		expect(JSON.parse(result.content[0].text)).toEqual({ items: [{ id: ENTRY, duration: 3600 }], meta: { total: 1 } });

		const request = solidtimeCalls().at(-1)!;
		expect(request.url.searchParams.get("member_id")).toBe(MEMBER);
		expect(request.headers.get("Authorization")).toBe(`Bearer ${KEY}`);
		expect(request.redirect).toBe("manual");
	});

	it("refuses a switched-off operation without contacting solidtime", async () => {
		const token = await accessToken();
		const result = await mcp(token, "tools/call", { name: "solidtime_start_timer", arguments: { billable: true } });
		expect(result?.isError ?? true).toBe(true);
		expect(solidtimeCalls()).toHaveLength(0);
	});

	it("refuses unless the permission is exactly true, in the right place", async () => {
		const placed = (area: string, level: Level, name: string): Permissions => ({ solidtime: { enabled: true, actions: { [area]: { [level]: { [name]: true } } }, settings: {} } });
		const refused: [string, Permissions][] = [
			["delete_everything", placed("time", "delete", "delete_everything")],
			["constructor", placed("time", "read", "constructor")],
			["get_account", {}],
			["get_account", allow()],
			["get_account", allow("list_tags")],
			["get_account", only(solidtime, { get_account: false })],
			["get_account", only(solidtime, { get_account: "true" })],
			["get_account", only(solidtime, { get_account: true }, { enabled: false })],
			["get_account", { otherapp: allow("get_account").solidtime! }],
			["delete_tag", placed("projects", "write", "delete_tag")], // the wrong level
			["delete_tag", placed("time", "delete", "delete_tag")], // the wrong area
			["create_time_entry", placed("time", "read", "create_time_entry")],
		];
		for (const [name, permissions] of refused) {
			await expect(runOperation(name, { ...PERIOD, billable: true }, KEYS, permissions), name).rejects.toThrow("Refused");
		}
		expect(calls).toHaveLength(0);
	});

	it("keeps apps apart: each gets only its own permissions and its own key", async () => {
		const other: AppModule = {
			...solidtime, id: "other", title: "Other", baseUrl: "https://other.example", secret: "OTHER_KEY",
			prepare: { routes: [], run: async () => ({}) },
			operations: {
				look: { ...solidtime.operations.list_tags!, routes: ["GET /things"], run: (_, call) => call("GET /things") },
				reach: { ...solidtime.operations.list_tags!, routes: ["GET /things"], run: (_, call) => call("GET /secrets") },
			},
		};
		const permissions = { ...allow("get_account"), ...everything(other) };
		const keys = { ...KEYS, OTHER_KEY: "other-key" } as Env;
		answers["GET https://other.example/things"] = () => Response.json({ fine: true });
		expect(await runOperation("look", {}, keys, permissions, other)).toEqual({ fine: true });
		expect(calls.at(-1)!.headers.get("Authorization")).toBe("Bearer other-key");
		await expect(runOperation("reach", {}, keys, permissions, other)).rejects.toThrow("Refused");
		await expect(runOperation("look", {}, KEYS, permissions, other)).rejects.toThrow("has not been added");
		expect(calls).toHaveLength(1);
	});

	it("has permissions.ts and the apps in step, and gives reading no way to change anything", async () => {
		const { PERMISSIONS } = await vi.importActual<typeof import("../permissions")>("../permissions");
		expect(Object.keys(PERMISSIONS).sort()).toEqual(APPS.map((app) => app.id).sort());
		for (const app of APPS) {
			const own = (PERMISSIONS as Permissions)[app.id]!;
			expect(Object.keys(own.actions).sort(), app.id).toEqual(Object.keys(app.areas).sort());
			for (const area of Object.keys(app.areas)) {
				expect(Object.keys(LEVELS)).toEqual(expect.arrayContaining(Object.keys(own.actions[area]!)));
				for (const level of Object.keys(LEVELS) as Level[]) {
					const names = Object.entries(app.operations).filter(([, o]) => o.area === area && o.level === level).map(([name]) => name);
					expect(Object.keys(own.actions[area]![level] ?? {}).sort(), `${app.id} ${area} ${level}`).toEqual(names.sort());
				}
			}
			for (const operation of Object.values(app.operations)) {
				if (operation.level === "read") for (const route of operation.routes) expect(route).toMatch(readOnly(app));
			}
			for (const route of app.prepare.routes) expect(route).toMatch(readOnly(app));
			for (const query of app.readQueries ?? []) expect(query).toMatch(/^query (?!.*(mutation|subscription))/s);
		}
	});

	it("warns about the same things in permissions.ts as in the code", () => {
		const app = { "\tsolidtime: {": solidtime, "\tgithub: {": github, "\tgithub_org: {": githubOrg };
		let current: AppModule | undefined;
		let checked = 0;
		for (const line of permissionsFile.split("\n")) {
			current = app[line as keyof typeof app] ?? current;
			const [, name, comment = ""] = line.match(/^\t{5}(\w+): (?:true|false),(?:\s*\/\/ (.*))?$/) ?? [];
			if (!name) continue;
			const shown = comment.match(/^[A-Z]{4,}(, [A-Z]{4,})*(?=\.|$)/)?.[0].split(", ") ?? [];
			expect(shown, `${current!.id} ${name}`).toEqual([...(current!.operations[name]!.marks ?? [])]);
			checked++;
		}
		expect(checked).toBe(APPS.flatMap((a) => Object.keys(a.operations)).length);
	});

	it("puts everything that deletes, emails, or touches people and keys at the right level", () => {
		for (const [name, { routes, level, marks = [] }] of Object.entries(solidtime.operations)) {
			const uses = (pattern: RegExp) => routes.some((route) => pattern.test(route));
			expect(uses(/^DELETE |\/revoke$/), name).toBe(level === "delete");
			if (uses(/\/(invitations|invite-placeholder)\b/) && uses(/^POST /)) expect([level, marks], name).toEqual(["share", expect.arrayContaining(["EMAILS"])]);
			if (uses(/\/(export|download|download-e-invoice)$/)) expect(level, name).toBe("share");
			if (uses(/api-tokens/)) expect(marks, name).toContain("KEYS");
			if (uses(/\/members?\b/)) expect(marks, name).toContain("OTHERS");
			// The answer to this would hold a key without limits.
			expect(routes, name).not.toContain("POST /users/me/api-tokens");
			// These need the owner's password, which an agent must never have.
			expect(routes, name).not.toContain("DELETE /organizations/{organization}");
			expect(routes, name).not.toContain("DELETE /users/{user}");
		}
	});

	it("rejects IDs and dates that are not in the expected form", async () => {
		await expect(runOperation("get_invoice", { invoice_id: "../../users/me/api-tokens" })).rejects.toThrow();
		await expect(runOperation("list_time_entries", { start: "yesterday", end: "now" })).rejects.toThrow();
		expect(calls).toHaveLength(0);
	});

	it("leaves private invoice details out", async () => {
		answers[`GET ${API}/organizations/${ORG}/invoices/${ENTRY}`] = () =>
			Response.json({
				data: {
					id: ENTRY, reference: "INV-1", payment_iban: "SECRET-IBAN", seller_vatin: "SECRET-TAX", seller_address_line_1: "SECRET-STREET",
					notes: "SECRET-NOTE", recipient: { name: "Client", email: "SECRET-MAIL" }, entries: [{ name: "Work", unit_price: 100, quantity: 2 }],
				},
			});
		const text = JSON.stringify(await runOperation("get_invoice", { invoice_id: ENTRY }));
		expect(text).toContain("INV-1");
		expect(text).not.toContain("SECRET");
	});

	it("says there is no timer when solidtime has none", async () => {
		answers[`GET ${API}/users/me/time-entries/active`] = () => new Response("{}", { status: 404 });
		expect(await runOperation("get_running_timer", {})).toEqual({ running: null });
	});

	it("stops when it can't tell which organization to use", async () => {
		const one = { id: MEMBER, organization: { id: ORG, name: "A", currency: "CAD" } };
		answers[`GET ${API}/users/me/memberships`] = () => Response.json({ data: [one, one] });
		await expect(runOperation("list_tags", {})).rejects.toThrow("several organizations");
	});
});

describe("GitHub commits", () => {
	const ME = "U_me";
	const WEEK = { start: "2026-12-14T08:00:00Z", end: "2026-12-21T08:00:00Z" };
	const TOKENS = { GITHUB_COMMITS_TOKEN: "test-github-token" } as unknown as Env;
	const reading: Permissions = {
		...only(github, { list_my_commits: true }),
		...only(githubOrg, { list_my_commits: true }),
	};
	const done = { hasNextPage: false, endCursor: null };
	const repo = (name: string, pushedAt: string | null = "2026-12-20T00:00:00Z") => ({ id: `R_${name}`, nameWithOwner: `example/${name}`, pushedAt });
	const commit = (oid: string, authoredDate: string, user: string | null = ME) => ({
		oid, authoredDate, committedDate: authoredDate, message: `work ${oid}`, author: { user: user && { id: user } },
	});
	const branch = (name: string, nodes: unknown[], next: string | null = null) => ({
		name, target: { id: `tip-${name}`, history: { pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes } },
	});

	/** Answers like GitHub: by which question was asked. */
	function gitHubAnswers(pages: unknown[][], branches: (repository: string, after: string | null) => unknown, further: (tip: string, after: string) => unknown = () => null) {
		vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input as RequestInfo, init);
			const body = await request.text();
			calls.push({ method: request.method, url: new URL(request.url), headers: request.headers, body, redirect: request.redirect });
			const { query, variables } = JSON.parse(body);
			if (query.startsWith("query Who")) return Response.json({ data: { viewer: { id: ME } } });
			if (query.startsWith("query Repositories")) {
				const page = Number(variables.after ?? 0);
				const pageInfo = page + 1 < pages.length ? { hasNextPage: true, endCursor: String(page + 1) } : done;
				return Response.json({ data: { viewer: { repositories: { pageInfo, nodes: pages[page] } } } });
			}
			if (query.startsWith("query MoreCommits")) return Response.json({ data: { node: further(variables.tip, variables.after) } });
			return Response.json({ data: { node: branches(variables.repository, variables.after) } });
		});
	}
	const list = (args: unknown = WEEK, app = github, keys = TOKENS) => runOperation("list_my_commits", args, keys, reading, app) as Promise<any>;

	it("returns only the owner's commits, once each, from every branch and repository", async () => {
		gitHubAnswers([[repo("one"), repo("two")], [repo("old", "2026-11-01T00:00:00Z"), repo("empty", null)]], (repository) => ({
			refs: {
				pageInfo: done,
				nodes:
					repository === "R_one"
						? [branch("main", [commit("a", "2026-12-16T10:00:00Z")]), branch("draft", [commit("a", "2026-12-16T10:00:00Z"), commit("b", "2026-12-15T10:00:00Z")])]
						: [branch("main", [commit("c", "2026-12-17T10:00:00Z"), commit("d", "2026-12-17T11:00:00Z", "U_other"), commit("e", "2026-12-17T12:00:00Z", null)]), { name: "odd", target: {} }],
			},
		}));
		expect(await list()).toEqual({
			commits: [
				{ repository: "example/one", branch: "draft", authored_at: "2026-12-15T10:00:00Z", committed_at: "2026-12-15T10:00:00Z", message: "work b" },
				{ repository: "example/one", branch: "main", authored_at: "2026-12-16T10:00:00Z", committed_at: "2026-12-16T10:00:00Z", message: "work a" },
				{ repository: "example/two", branch: "main", authored_at: "2026-12-17T10:00:00Z", committed_at: "2026-12-17T10:00:00Z", message: "work c" },
			],
			repositories_with_pushes: ["example/one", "example/two"],
			incomplete: false,
		});
		const asked = JSON.parse(calls.at(-1)!.body).variables;
		expect(asked).toMatchObject({ me: ME, since: WEEK.start, until: WEEK.end });
		expect(calls.every((c) => c.url.href === "https://api.github.com/graphql" && c.headers.get("Authorization") === "Bearer test-github-token")).toBe(true);
		expect(calls.every((c) => c.headers.get("User-Agent") === "agent-proxy")).toBe(true);
	});

	it("reads every page of branches", async () => {
		gitHubAnswers([[repo("one")]], (_, after) => ({
			refs: after
				? { pageInfo: done, nodes: [branch("z", [commit("b", "2026-12-16T10:00:00Z")])] }
				: { pageInfo: { hasNextPage: true, endCursor: "next" }, nodes: [branch("a", [commit("a", "2026-12-15T10:00:00Z")])] },
		}));
		expect((await list()).commits).toHaveLength(2);
	});

	it("reads a busy branch to the end, and branches with the same tip once", async () => {
		const many = (from: number, count: number) => Array.from({ length: count }, (_, i) => commit(`c${from + i}`, "2026-12-15T10:00:00Z"));
		gitHubAnswers(
			[[repo("one")]],
			() => ({ refs: { pageInfo: done, nodes: [branch("main", many(0, 100), "p2"), { ...branch("main", many(0, 100), "p2"), name: "same" }] } }),
			(tip, after) => {
				expect(tip).toBe("tip-main");
				return after === "p2"
					? { history: { pageInfo: { hasNextPage: true, endCursor: "p3" }, nodes: [...many(100, 99), commit("x", "2026-12-15T10:00:00Z", "U_other")] } }
					: { history: { pageInfo: done, nodes: many(199, 20) } };
			},
		);
		const result = await list();
		expect(result.commits).toHaveLength(219);
		expect(result.incomplete).toBe(false);
		expect(calls).toHaveLength(5); // who, repositories, branches, two further pages
		expect(JSON.parse(calls.at(-1)!.body).variables).toMatchObject({ me: ME, since: WEEK.start, until: WEEK.end });
	});

	it("reads every repository before it reads a busy branch further, and says so when it stops", async () => {
		gitHubAnswers(
			[Array.from({ length: 20 }, (_, i) => repo(`r${i}`))],
			(repository) => ({ refs: { pageInfo: done, nodes: [branch(`main-${repository}`, [commit(repository, "2026-12-15T10:00:00Z")], "p2")] } }),
			(tip, after) => ({ history: { pageInfo: { hasNextPage: true, endCursor: `${after}+` }, nodes: [commit(`${tip}${after}`, "2026-12-15T10:00:00Z")] } }),
		);
		const result = await list();
		expect(result.incomplete).toBe(true);
		expect(result.could_not_read).toBeUndefined();
		expect(new Set(result.commits.map((c: any) => c.repository)).size).toBe(20);
		expect(calls.length).toBeLessThan(50);
	});

	it("says so when a branch's history is missing from the answer", async () => {
		gitHubAnswers([[repo("one")]], () => ({ refs: { pageInfo: done, nodes: [{ name: "main", target: { id: "t", history: null } }] } }));
		expect((await list()).incomplete).toBe(true);
	});

	it("says so when something could be missing, and stays under Cloudflare's limit", async () => {
		gitHubAnswers([[repo("busy"), repo("closed")]], (repository) =>
			repository === "R_closed" ? null : { refs: { pageInfo: done, nodes: [branch("main", [commit("a", "2026-12-15T10:00:00Z")], "p2")] } },
		);
		expect(await list()).toMatchObject({ incomplete: true, could_not_read: ["example/closed"] });

		calls = [];
		gitHubAnswers([Array.from({ length: 90 }, (_, i) => repo(`r${i}`))], () => ({ refs: { pageInfo: done, nodes: [] } }));
		const many = await list();
		expect(many.incomplete).toBe(true);
		expect(calls.length).toBeLessThan(50);
		expect(many.could_not_read.length + calls.length - 2).toBe(90);
	});

	describe("the other switches", () => {
		const API = "https://api.github.com";
		const every = everything(github);
		const look = (name: string, args: unknown) => runOperation(name, args, TOKENS, every, github) as Promise<any>;
		const answer = (path: string, body: unknown) => (answers[`GET ${API}${path}`] = () => Response.json(body as object));
		beforeEach(() => {
			answers[`POST ${API}/graphql`] = () => Response.json({ data: { viewer: { id: ME } } });
		});
		const PATCH = "@@ -1 +1 @@\n-SECRET-CODE";
		const full = { sha: "abc", commit: { author: { name: "A", email: "SECRET@MAIL", date: "2026-12-15T10:00:00Z" }, message: "work" }, author: { login: "someone" }, files: [{ filename: "a.ts", status: "modified", additions: 1, deletions: 1, patch: PATCH, raw_url: "SECRET-URL" }] };

		it("shows code only where it says so", async () => {
			answer("/repos/example/one.js/commits/abc", full);
			answer("/repos/example/one.js/compare/main...feature%2Fx", { status: "ahead", commits: [full], files: full.files });
			const asked = { repository: "example/one.js", commit: "abc" };
			const names = await look("list_commit_files", asked);
			expect(names).toMatchObject({ author: "someone", files: [{ filename: "a.ts", additions: 1 }] });
			expect(JSON.stringify(names)).not.toContain("SECRET");
			expect(JSON.stringify(await look("compare_branches", { repository: "example/one.js", base: "main", head: "feature/x" }))).not.toContain("SECRET");
			expect((await look("read_commit", asked)).files[0].changes).toBe(PATCH);
			expect((await look("read_comparison", { repository: "example/one.js", base: "main", head: "feature/x" })).files[0].changes).toBe(PATCH);
		});

		it("reads a text file, and lists a folder without its contents", async () => {
			answer("/repos/example/one/contents/docs/caf%C3%A9%20%23.md", { type: "file", encoding: "base64", path: "docs/café #.md", size: 6, content: "aMOpbGxv\n" });
			expect((await look("read_file", { repository: "example/one", path: "docs/café #.md", ref: "main" })).text).toBe("héllo");
			expect(calls.at(-1)!.url.searchParams.get("ref")).toBe("main");
			await expect(look("list_files", { repository: "example/one", path: "docs/café #.md" })).rejects.toThrow("not a folder");
			answer("/repos/example/one/contents/", [{ name: "a", path: "a", type: "file", size: 1, content: "SECRET" }]);
			expect(await look("list_files", { repository: "example/one" })).toEqual({ items: [{ name: "a", path: "a", type: "file", size: 1 }] });
		});

		it("never lets a name or path lead to another address", async () => {
			for (const path of ["../../../user/repos", "a/../b", "a//b", "/a", "a/.", "a\\b", "a\nb"]) {
				await expect(look("read_file", { repository: "example/one", path }), path).rejects.toThrow("Invalid path");
			}
			for (const repository of ["example/..", "example/one/..", "../user", "example", "example/one?x"]) {
				await expect(look("get_repository", { repository }), repository).rejects.toThrow();
			}
			await look("read_commit", { repository: "example/one", commit: "a/../../x?y#z" }).catch(() => {});
			expect(calls.at(-1)!.url.href).toBe(`${API}/repos/example/one/commits/a%2F..%2F..%2Fx%3Fy%23z`);
			expect(calls.every((c) => c.url.pathname === "/graphql" || c.url.pathname.startsWith("/repos/example/one/"))).toBe(true);
		});
	});

	it("refuses any question that isn't one of its own", async () => {
		const meddling: AppModule = {
			...github,
			prepare: { routes: [], run: async () => ({}) },
			operations: {
				list_my_commits: { ...github.operations.list_my_commits!, run: (_, call) => call("POST /graphql", { body: { query: "mutation { deleteRef }" } }) },
			},
		};
		await expect(list(WEEK, meddling)).rejects.toThrow("Refused");
		expect(calls).toHaveLength(0);
	});

	it("keeps the organization's token apart, and asks for it when it's missing", async () => {
		await expect(list(WEEK, githubOrg)).rejects.toThrow("The GitHub organization key has not been added");
		gitHubAnswers([[repo("one")]], () => ({ refs: { pageInfo: done, nodes: [] } }));
		await list(WEEK, githubOrg, { ...TOKENS, GITHUB_ORG_COMMITS_TOKEN: "test-org-token" } as unknown as Env);
		expect(calls.every((c) => c.headers.get("Authorization") === "Bearer test-org-token")).toBe(true);
	});

	it("rejects long, backward and unclear periods", async () => {
		for (const period of [{ start: WEEK.end, end: WEEK.start }, { start: "2026-01-01T00:00:00Z", end: "2026-12-01T00:00:00Z" }, { start: "last week", end: "now" }]) {
			await expect(list(period)).rejects.toThrow();
		}
		expect(calls).toHaveLength(0);
	});

	it("passes on nothing GitHub says when it can't answer", async () => {
		answers["POST https://api.github.com/graphql"] = () => Response.json({ errors: [{ message: "SECRET-DETAIL" }] });
		await expect(list()).rejects.toThrow(/^GitHub could not answer that\.$/);
	});
});

describe("changes, once switched on", () => {
	const TIME = `${API}/organizations/${ORG}/time-entries`;
	const WITHIN = { period_start: PERIOD.start, period_end: PERIOD.end };
	const every = everything(solidtime);

	it("changes and deletes only the owner's own time, though solidtime would allow more", async () => {
		answers[`GET ${TIME}`] = () => Response.json({ data: [{ id: ENTRY }] });
		answers[`PUT ${TIME}/${ENTRY}`] = () => Response.json({ data: { id: ENTRY, description: "new", user_id: "hidden" } });
		answers[`DELETE ${TIME}`] = () => Response.json({ success: [ENTRY], error: [] });
		expect(await runOperation("update_time_entry", { time_entry_id: ENTRY, ...WITHIN, description: "new" }, KEYS, every)).toEqual({ id: ENTRY, description: "new" });
		expect(JSON.parse(calls.at(-1)!.body)).toEqual({ description: "new" });
		await runOperation("delete_time_entries", { time_entry_ids: [ENTRY], ...WITHIN }, KEYS, every);
		expect(calls.at(-1)!.url.searchParams.getAll("ids[]")).toEqual([ENTRY]);
		const checks = calls.filter((c) => c.method === "GET" && c.url.pathname.endsWith("/time-entries"));
		expect(checks.map((c) => c.url.searchParams.get("member_id"))).toEqual([MEMBER, MEMBER]);

		calls = [];
		const other = { ...WITHIN, description: "x" };
		await expect(runOperation("update_time_entry", { time_entry_id: ORG, ...other }, KEYS, every)).rejects.toThrow("Nothing was changed");
		await expect(runOperation("update_time_entries", { time_entry_ids: [ENTRY, ORG], ...other }, KEYS, every)).rejects.toThrow("Nothing was changed");
		await expect(runOperation("delete_time_entries", { time_entry_ids: [ENTRY, ORG], ...WITHIN }, KEYS, every)).rejects.toThrow("Nothing was changed");
		expect(calls.every((c) => c.method === "GET")).toBe(true);
	});

	it("keeps a project's client when something else changes", async () => {
		const project = `${API}/organizations/${ORG}/projects/${ENTRY}`;
		answers[`GET ${project}`] = () => Response.json({ data: { id: ENTRY, name: "P", color: "#123456", is_billable: true, client_id: MEMBER, billable_rate: 100 } });
		answers[`PUT ${project}`] = () => Response.json({ data: { id: ENTRY } });
		await runOperation("update_project", { project_id: ENTRY, name: "New" }, KEYS, every);
		expect(JSON.parse(calls.at(-1)!.body)).toEqual({ name: "New", color: "#123456", is_billable: true, client_id: MEMBER });
	});

	it("shares a report only through its own switch", async () => {
		answers[`POST ${API}/organizations/${ORG}/reports`] = () => Response.json({ data: { id: ENTRY, shareable_link: "SECRET-LINK" } });
		const report = { name: "R", ...PERIOD, group: "project", sub_group: "task", history_group: "day", is_public: true, member_ids: [ORG] };
		expect(JSON.stringify(await runOperation("create_report", report, KEYS, every))).not.toContain("SECRET");
		expect(JSON.parse(calls.at(-1)!.body)).toMatchObject({ is_public: false, properties: { member_ids: [MEMBER], group: "project" } });
	});

	it("copes with an empty answer", async () => {
		answers[`DELETE ${API}/organizations/${ORG}/tags/${ENTRY}`] = () => new Response(null, { status: 204 });
		expect(await runOperation("delete_tag", { tag_id: ENTRY }, KEYS, every)).toEqual({ done: true });
	});

	it("adds a time entry only for the owner", async () => {
		answers[`POST ${API}/organizations/${ORG}/time-entries`] = () => Response.json({ data: { id: ENTRY } });
		await runOperation("create_time_entry", { ...PERIOD, billable: true, member_id: "someone-else" }, KEYS, allow("create_time_entry"));
		expect(JSON.parse(calls.at(-1)!.body)).toEqual({ ...PERIOD, billable: true, member_id: MEMBER });
	});

	it("adds a past time entry with its project, task and description, and hides the rest", async () => {
		const entry = { start: "2020-01-31T22:00:00Z", end: "2020-01-31T22:30:00Z", project_id: ENTRY, task_id: ORG, description: "Example", billable: false };
		answers[`POST ${API}/organizations/${ORG}/time-entries`] = () => Response.json({ data: { id: ENTRY, ...entry, user_id: "hidden" } }, { status: 201 });
		const permissions = allow("create_time_entry");
		expect(await runOperation("create_time_entry", entry, KEYS, permissions)).toEqual({ id: ENTRY, ...entry });
		expect(JSON.parse(calls.at(-1)!.body)).toEqual({ ...entry, member_id: MEMBER });
		const sent = calls.length;
		for (const wrong of [{ start: "yesterday" }, { end: undefined }, { billable: undefined }, { project_id: "Admin" }]) {
			await expect(runOperation("create_time_entry", { ...entry, ...wrong }, KEYS, permissions)).rejects.toThrow();
		}
		expect(calls).toHaveLength(sent);
	});

	it("makes an invoice from the saved seller details without showing them", async () => {
		answers[`GET ${API}/organizations/${ORG}/invoice-settings`] = () =>
			Response.json({ data: { seller_name: "Me", seller_vatin: "SECRET-TAX", logo_url: "x", footer_default: "f", notes_default: null } });
		answers[`POST ${API}/organizations/${ORG}/invoices`] = () =>
			Response.json({ data: { id: ENTRY, status: "draft", seller_vatin: "SECRET-TAX", recipient: { name: "Client" }, entries: [] } });
		const result = await runOperation(
			"create_draft_invoice",
			{ invoice_recipient_id: ENTRY, reference: "INV-2", date: "2026-12-28", lines: [{ name: "Work", unit_price: 100, quantity: 1 }] },
			KEYS,
			allow("create_draft_invoice"),
		);
		expect(JSON.parse(calls.at(-1)!.body)).toMatchObject({ seller_name: "Me", seller_vatin: "SECRET-TAX", currency: "CAD", reference: "INV-2" });
		expect(JSON.stringify(result)).not.toContain("SECRET");
		expect(result).toMatchObject({ status: "draft" });
		expect(result).not.toHaveProperty("warning");
		expect(calls.map((c) => `${c.method} ${c.url.pathname.split("/").at(-1)}`)).toEqual(["GET memberships", "GET invoice-settings", "POST invoices"]);
	});

	it("warns when solidtime doesn't make the invoice a draft", async () => {
		answers[`GET ${API}/organizations/${ORG}/invoice-settings`] = () => Response.json({ data: { seller_name: "Me" } });
		answers[`POST ${API}/organizations/${ORG}/invoices`] = () => Response.json({ data: { id: ENTRY, status: "sent", entries: [] } });
		const invoice = { invoice_recipient_id: ENTRY, reference: "INV-3", date: "2026-12-28", lines: [{ name: "Work", unit_price: 100, quantity: 1 }] };
		const permissions = allow("create_draft_invoice");
		expect(await runOperation("create_draft_invoice", invoice, KEYS, permissions)).toHaveProperty("warning");
	});
});

describe("the API key stays hidden", () => {
	const failing: [string, () => Response | Promise<Response>][] = [
		["a rejected key", () => Response.json({ message: `bad ${KEY}` }, { status: 401 })],
		["rejected values", () => Response.json({ errors: { a: [`Bearer ${KEY} is wrong`] } }, { status: 422 })],
		["a server error", () => new Response(`trace ${KEY}`, { status: 500 })],
		["a redirect", () => new Response(null, { status: 302, headers: { Location: `https://evil.example/${KEY}` } })],
		["an unreadable answer", () => new Response(`<html>${KEY}`)],
		["no answer", () => Promise.reject(new Error(`failed with ${KEY}`))],
	];
	it.each(failing)("on %s", async (_, answer) => {
		const logged = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn")];
		const token = await accessToken();
		answers[`GET ${API}/organizations/${ORG}/tags`] = answer;
		const result = await mcp(token, "tools/call", { name: "solidtime_list_tags", arguments: {} });
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result)).not.toContain(KEY);
		expect(JSON.stringify(logged.map((l) => l.mock.calls))).not.toContain(KEY);
		expect(calls.every((c) => c.url.host !== "evil.example")).toBe(true);
	});

	it("says so when the key has not been added", async () => {
		await expect(runOperation("list_tags", {}, {} as Env)).rejects.toThrow("has not been added");
	});
});
