import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env as testEnv } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Permissions } from "../permissions";
import { APPS } from "../src/apps";
import { github, githubOrg } from "../src/apps/github";
import { solidtime } from "../src/apps/solidtime";
import { runOperation as runGated } from "../src/gate";
import worker from "../src/index";
import type { AppModule, Env } from "../src/types";

const env = testEnv as unknown as Env;
const OWNER = 4242;
vi.mock("../permissions", async (original) => {
	const real = await original<typeof import("../permissions")>();
	const all = (names: string[], value: boolean) => Object.fromEntries(names.map((name) => [name, value]));
	return {
		...real,
		OWNER_GITHUB_ID: 4242,
		PERMISSIONS: {
			solidtime: {
				enabled: true,
				read: all(Object.keys(real.PERMISSIONS.solidtime.read), true),
				change: all(Object.keys(real.PERMISSIONS.solidtime.change), false),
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
const allow = (part: Partial<Permissions[string]>): Permissions => ({
	solidtime: { enabled: true, read: {}, change: {}, settings: {}, ...part },
});
const runOperation = (name: string, args: unknown, keys: Env = KEYS, permissions?: Permissions, app: AppModule = solidtime) =>
	runGated(app, name, args, keys, permissions);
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
async function signInToGitHubReturn() {
	const { client_id } = (await (await register()).json()) as { client_id: string };
	const query = new URLSearchParams({
		response_type: "code", client_id, redirect_uri: CALLBACK, state: "claude-state", scope: "agent-proxy",
		code_challenge: await challenge(), code_challenge_method: "S256", resource: `${ORIGIN}/mcp`,
	});
	const consent = await send(`/authorize?${query}`);
	const handle = (await consent.text()).match(/name="handle" value="([^"]+)"/)![1]!;
	const toGitHub = await post("/authorize", { handle, decision: "approve" }, { Cookie: cookies(consent) });
	const github = new URL(toGitHub.headers.get("Location")!);
	const back = await send(`/callback?code=gh-code&state=${encodeURIComponent(github.searchParams.get("state")!)}`, {
		headers: { Cookie: cookies(toGitHub) },
	});
	return { client_id, consent, github, back };
}

async function accessToken(): Promise<string> {
	const { client_id, back } = await signInToGitHubReturn();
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
	it("connects, sees which operations are off, and runs an allowed one", async () => {
		const token = await accessToken();
		const hello = await mcp(token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
		expect(hello.serverInfo.name).toBe("agent-proxy");
		const { tools } = await mcp(token, "tools/list");
		expect(tools.map((t: any) => t.name).sort()).toEqual(Object.keys(solidtime.operations).map((n) => `solidtime_${n}`).sort());
		expect(tools.filter((t: any) => t.description.startsWith("NOT ALLOWED")).map((t: any) => t.name)).toEqual([
			"solidtime_create_time_entry", "solidtime_create_draft_invoice",
		]);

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
		const result = await mcp(token, "tools/call", { name: "solidtime_create_time_entry", arguments: { ...PERIOD, billable: true } });
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain("Refused");
		expect(solidtimeCalls()).toHaveLength(0);
	});

	it("refuses unless the permission is exactly true, in the right place", async () => {
		const refused: [string, Permissions][] = [
			["delete_time_entry", allow({ change: { delete_time_entry: true } })],
			["constructor", allow({ read: { constructor: true } as never })],
			["get_account", {}],
			["get_account", allow({})],
			["get_account", allow({ enabled: false, read: { get_account: true } })],
			["get_account", allow({ read: { get_account: "true" as never } })],
			["get_account", { otherapp: allow({ read: { get_account: true } }).solidtime! }],
			["create_time_entry", allow({ read: { create_time_entry: true } })],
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
		const permissions = { ...allow({ read: { get_account: true } }), other: { enabled: true, read: { look: true, reach: true }, change: {}, settings: {} } };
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
			for (const kind of ["read", "change"] as const) {
				const names = Object.entries(app.operations).filter(([, operation]) => operation.kind === kind).map(([name]) => name);
				expect(Object.keys(own[kind]).sort(), `${app.id} ${kind}`).toEqual(names.sort());
			}
			for (const operation of Object.values(app.operations)) {
				if (operation.kind === "read") for (const route of operation.routes) expect(route).toMatch(readOnly(app));
			}
			for (const route of app.prepare.routes) expect(route).toMatch(readOnly(app));
			for (const query of app.readQueries ?? []) expect(query).toMatch(/^query (?!.*(mutation|subscription))/s);
		}
	});

	it("has no way to delete in solidtime, or to reach keys, members or exports", () => {
		for (const route of Object.values(solidtime.operations).flatMap((operation) => operation.routes)) {
			expect(route).not.toMatch(/^(DELETE|PUT|PATCH) |api-tokens|members\b|invitations|import|export|download/);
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
		github: { enabled: true, read: { list_my_commits: true }, change: {}, settings: {} },
		github_org: { enabled: true, read: { list_my_commits: true }, change: {}, settings: {} },
	};
	const done = { hasNextPage: false, endCursor: null };
	const repo = (name: string, pushedAt: string | null = "2026-12-20T00:00:00Z") => ({ id: `R_${name}`, nameWithOwner: `example/${name}`, pushedAt });
	const commit = (oid: string, authoredDate: string, user: string | null = ME) => ({
		oid, authoredDate, committedDate: authoredDate, message: `work ${oid}`, author: { user: user && { id: user } },
	});
	const branch = (name: string, nodes: unknown[], more = false) => ({ name, target: { history: { pageInfo: { hasNextPage: more }, nodes } } });

	/** Answers like GitHub: by which question was asked. */
	function gitHubAnswers(pages: unknown[][], branches: (repository: string, after: string | null) => unknown) {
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

	it("says so when something could be missing, and stays under Cloudflare's limit", async () => {
		gitHubAnswers([[repo("busy"), repo("closed")]], (repository) =>
			repository === "R_closed" ? null : { refs: { pageInfo: done, nodes: [branch("main", [commit("a", "2026-12-15T10:00:00Z")], true)] } },
		);
		expect(await list()).toMatchObject({ incomplete: true, could_not_read: ["example/closed"] });

		calls = [];
		gitHubAnswers([Array.from({ length: 90 }, (_, i) => repo(`r${i}`))], () => ({ refs: { pageInfo: done, nodes: [] } }));
		const many = await list();
		expect(many.incomplete).toBe(true);
		expect(calls.length).toBeLessThan(50);
		expect(many.could_not_read.length + calls.length - 2).toBe(90);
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
	it("adds a time entry only for the owner", async () => {
		answers[`POST ${API}/organizations/${ORG}/time-entries`] = () => Response.json({ data: { id: ENTRY } });
		await runOperation("create_time_entry", { ...PERIOD, billable: true, member_id: "someone-else" }, KEYS, allow({ change: { create_time_entry: true } }));
		expect(JSON.parse(calls.at(-1)!.body)).toEqual({ ...PERIOD, billable: true, member_id: MEMBER });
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
			allow({ change: { create_draft_invoice: true } }),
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
		const permissions = allow({ change: { create_draft_invoice: true } });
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
