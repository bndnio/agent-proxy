import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env as testEnv } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type Change, control, type Control } from "../src/control";
import worker from "../src/index";
import type { Env } from "../src/types";
import { hash, sha256, toBase64Url } from "../src/webauthn";
import html from "../src/panel/page.html?raw";

vi.mock("../permissions", async (original) => ({ ...(await original<typeof import("../permissions")>()), OWNER_GITHUB_ID: 4242 }));

const SITE = "https://agent-proxy.example.com";
const AGENTS = SITE;
const PANEL = `${SITE}/panel`;
const CODE = "a-made-up-setup-code-1234";
const env = {
	...(testEnv as object), PANEL_SETUP_CODE: CODE, GITHUB_CLIENT_ID: "test-client", GITHUB_CLIENT_SECRET: "test-secret",
	REGISTER_LIMITER: { limit: async () => ({ success: true }) },
} as unknown as Env;
const ALLOWED = ["solidtime/create_draft_invoice", "solidtime/get_account", "solidtime/list_time_entries", "github/list_my_commits"];

let passkey: CryptoKeyPair;
let session = "";
let githubId = 4242;
beforeAll(async () => {
	passkey = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
});
const appCalls: string[] = [];
beforeEach(async () => {
	appCalls.length = 0;
	githubId = 4242;
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const { url } = new Request(input as RequestInfo, init);
		if (url === "https://github.com/login/oauth/access_token") return Response.json({ access_token: "gh-token" });
		if (url === "https://api.github.com/user") return Response.json({ id: githubId });
		appCalls.push(url);
		if (url.endsWith("/users/me/memberships")) return Response.json({ data: [{ id: "m", organization: { id: "o", name: "Org", currency: "CAD" } }] });
		if (url.endsWith("/users/me")) return Response.json({ data: { timezone: "America/Vancouver" } });
		return new Response("unexpected", { status: 599 });
	});
	session = await signIn();
});
afterEach(() => vi.unstubAllGlobals());

// ---- Signing in to the page ----
async function send(url: string, init?: RequestInit, using: Env = env): Promise<Response> {
	const ctx = createExecutionContext();
	const response = await worker.fetch(new Request(url, { redirect: "manual", ...init }) as never, using, ctx);
	await waitOnExecutionContext(ctx);
	return response;
}
const jar = (response: Response) => response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
async function start() {
	const response = await send(`${PANEL}/sign-in`, { method: "POST", headers: { Origin: SITE } });
	return { response, cookie: jar(response), to: new URL(response.headers.get("Location")!) };
}
const comeBack = (state: string, cookie: string) => send(`${SITE}/callback?code=gh-code&state=${encodeURIComponent(state)}`, { headers: { Cookie: cookie } });
async function signIn(): Promise<string> {
	const { cookie, to } = await start();
	const back = await comeBack(to.searchParams.get("state")!, cookie);
	expect(back.status).toBe(200);
	return back.headers.getSetCookie().find((c) => c.startsWith("__Secure-panel="))!.split(";")[0]!;
}
const get = async (path: string, cookie = session) => send(PANEL + path, { headers: { Cookie: cookie } });
const post = async (path: string, body: unknown, headers: Record<string, string> = {}, using = env) =>
	send(PANEL + path, { method: "POST", body: JSON.stringify(body), headers: { Cookie: session, "Content-Type": "application/json", Origin: SITE, ...headers } }, using);
const state = async () => (await (await get("/api/state")).json()) as any;

// ---- A passkey ----
const ID = toBase64Url(new TextEncoder().encode("test-passkey"));
const bytes = (...parts: (Uint8Array | number[])[]) => new Uint8Array(parts.flatMap((part) => [...part]));
const data = async (flags: number, host = "agent-proxy.example.com", rest: Uint8Array | number[] = []) => bytes(await sha256(host), [flags], [0, 0, 0, 0], rest);
const client = (type: string, challenge: string, origin = SITE) => new TextEncoder().encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
/** Web Crypto gives r and s. A real passkey wraps them in DER. */
function der(raw: Uint8Array) {
	const part = (value: Uint8Array) => {
		let at = 0;
		while (at < 31 && value[at] === 0) at++;
		const short = value.subarray(at);
		const body = short[0]! & 0x80 ? bytes([0], short) : short;
		return bytes([2, body.length], body);
	};
	const both = bytes(part(raw.subarray(0, 32)), part(raw.subarray(32)));
	return bytes([0x30, both.length], both);
}
async function prove(challenge: string, { flags = 0x05, host, origin, key = passkey, type = "webauthn.get" }: { flags?: number; host?: string; origin?: string; key?: CryptoKeyPair; type?: string } = {}) {
	const clientData = client(type, challenge, origin);
	const authenticatorData = await data(flags, host);
	const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.privateKey, bytes(authenticatorData, await sha256(clientData))));
	return { challenge, id: ID, clientData: toBase64Url(clientData), authenticatorData: toBase64Url(authenticatorData), signature: toBase64Url(der(raw)) };
}
async function makePasskey(code = CODE, using = env) {
	const start = await post("/api/passkey/start", { code }, {}, using);
	if (!start.ok) return start;
	const { challenge } = (await start.json()) as any;
	const id = new TextEncoder().encode("test-passkey");
	const made = {
		id: ID, alg: -7, publicKey: toBase64Url((await crypto.subtle.exportKey("spki", passkey.publicKey)) as ArrayBuffer),
		clientData: toBase64Url(client("webauthn.create", challenge)),
		authenticatorData: toBase64Url(await data(0x45, undefined, bytes(new Uint8Array(16), [0, id.length], id, [0xa0]))),
	};
	return post("/api/passkey/finish", { code, challenge, made }, {}, using);
}
async function change(wanted: Change, how?: Parameters<typeof prove>[1]): Promise<Response> {
	const plan = await post("/api/prepare", { change: wanted });
	if (!plan.ok) return plan;
	const { passkey: needed, challenge } = (await plan.json()) as any;
	return post("/api/change", { change: wanted, proof: needed ? await prove(challenge, how) : null });
}
const add = async (name = "Coding agent", days = 90) => (await (await change({ type: "add", name, days })).json()) as { id: string; key: string };
const allow = async (id: string, apps: string[], actions: string[]) => {
	const { version } = (await state()).connections.find((c: any) => c.id === id);
	return change({ type: "access", id, version, apps, actions });
};
async function mcp(key: string, method: string, params: unknown = {}, using = env) {
	const response = await send(`${AGENTS}/mcp`, {
		method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	}, using);
	const text = await response.text();
	if (response.status !== 200) return { status: response.status };
	return { status: 200, ...JSON.parse(text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))!.slice(5)) };
}
const tools = async (key: string) => (await mcp(key, "tools/list")).result.tools.map((t: any) => t.name).sort();

describe("signing in to the page", () => {
	const strict = "HttpOnly; Secure; SameSite=Strict";

	it("lets in only the owner's GitHub account, with a strict cookie for /panel alone", async () => {
		const { response, cookie, to } = await start();
		expect(response.headers.get("Set-Cookie")).toMatch(/^__Secure-panel-start=[\w-]{43}; Path=\/callback; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/);
		expect(to.origin + to.pathname).toBe("https://github.com/login/oauth/authorize");
		// The callback address that the GitHub app already has, to the letter.
		expect(to.searchParams.get("redirect_uri")).toBe(`${SITE}/callback`);
		expect(to.searchParams.has("scope")).toBe(false);
		const back = await comeBack(to.searchParams.get("state")!, cookie);
		const given = back.headers.getSetCookie().find((c) => c.startsWith("__Secure-panel="))!;
		expect(given).toContain(`Path=/panel; Max-Age=43200; ${strict}`);
		expect(back.headers.get("Location")).toBeNull();
		expect((await get("", given.split(";")[0])).status).toBe(200);

		githubId = 9999;
		const other = await start();
		const refused = await comeBack(other.to.searchParams.get("state")!, other.cookie);
		expect(refused.status).toBe(403);
		expect(jar(refused)).not.toMatch(/__Secure-panel=/);
	});

	it("only takes GitHub's answer in the browser that asked, once", async () => {
		const one = await start(), two = await start();
		const state = one.to.searchParams.get("state")!;
		for (const [why, cookie, given] of [["no cookie", "", state], ["another browser", two.cookie, state], ["made up", one.cookie, "panel.made-up"]] as const) {
			const response = await comeBack(given, cookie);
			expect(response.status, why).toBe(400);
			expect(jar(response), why).not.toMatch(/__Secure-panel=[\w-]/);
		}
		expect((await comeBack(state, one.cookie)).status).toBe(200);
		expect((await comeBack(state, one.cookie)).status, "twice").toBe(400);
		expect((await send(`${PANEL}/sign-in`, { method: "POST", headers: { Origin: "https://evil.example" } })).status).toBe(403);
	});

	it("shows nothing without a session, and says how to sign in", async () => {
		for (const cookie of ["", "__Secure-panel=", `__Secure-panel=${"A".repeat(43)}`, session.slice(0, -1), session.replace("panel=", "panel-start=")]) {
			const front = await get("", cookie);
			expect(front.status, cookie).toBe(401);
			expect(await front.text()).toContain("Continue with GitHub");
			for (const path of ["/api/state", "/api/activity"]) expect((await get(path, cookie)).status, cookie + path).toBe(401);
			expect((await post("/api/change", { change: { type: "revoke", id: "claude" } }, { Cookie: cookie })).status, cookie).toBe(401);
		}
		expect((await state()).connections[0].revoked).toBeNull();
	});

	it("ends after an hour without use, after twelve in any case, and on signing out", async () => {
		const from = Date.now();
		const at = (minutes: number) => vi.useFakeTimers({ now: from + minutes * 60_000, toFake: ["Date"] });
		try {
			at(55);
			expect((await get("/api/state")).status).toBe(200);
			at(110);
			expect((await get("/api/state")).status, "still in use").toBe(200);
			at(171);
			expect((await get("/api/state")).status, "an hour without use").toBe(401);
			at(0);
			session = await signIn();
			for (let minutes = 50; minutes < 720; minutes += 50) {
				at(minutes);
				expect((await get("/api/state")).status).toBe(200);
			}
			at(721);
			expect((await get("/api/state")).status, "twelve hours").toBe(401);
		} finally {
			vi.useRealTimers();
		}
		session = await signIn();
		expect((await post("/api/sign-out", {})).headers.get("Set-Cookie")).toContain("Max-Age=0");
		expect((await get("/api/state")).status).toBe(401);
	});

	it("keeps agents and the page apart, both ways", async () => {
		// The page's session opens nothing for agents, wherever it is put.
		const value = session.split("=")[1]!;
		const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
		for (const headers of [{ Cookie: session }, { Authorization: `Bearer ${value}` }, { Authorization: `Bearer ap_${value}` }] as Record<string, string>[]) {
			expect((await send(`${SITE}/mcp`, { method: "POST", headers, body })).status).toBe(401);
		}
		// A return from GitHub for one can't finish the other.
		const { to, cookie } = await start();
		expect((await send(`${SITE}/callback?code=x&state=${to.searchParams.get("state")!.slice(6)}`, { headers: { Cookie: cookie } })).status).toBe(400);
		expect((await send(`${SITE}/connect`, { method: "POST", headers: { Origin: SITE, Cookie: cookie.replace("__Secure-panel-start", "__Host-connect") }, body: new URLSearchParams({ choice: "claude" }) })).status).toBeGreaterThanOrEqual(400);
	});

	it("takes changes only from the page itself", async () => {
		const body = { change: { type: "revoke", id: "claude" } };
		expect((await post("/api/change", body, { Origin: "https://evil.example" })).status).toBe(403);
		expect((await post("/api/change", body, { Origin: "null" })).status).toBe(403);
		expect((await post("/api/change", body, { "Content-Type": "text/plain" })).status).toBe(403);
		expect((await send(`${PANEL}/api/change`, { method: "POST", body: JSON.stringify(body), headers: { Cookie: session, "Content-Type": "application/json" } })).status).toBe(403);
		expect((await state()).connections[0].revoked).toBeNull();
	});

	it("serves a page that can only run its own script", async () => {
		const response = await get("");
		const policy = response.headers.get("Content-Security-Policy")!;
		const nonce = policy.match(/script-src 'nonce-([^']+)'/)![1]!;
		expect(policy).toContain("default-src 'none'");
		expect(await response.text()).toContain(`<script nonce="${nonce}">`);
		expect((await get("")).headers.get("Content-Security-Policy")).not.toContain(nonce);
		expect(html).not.toMatch(/ style="| on\w+="|https?:\/\//);
		expect(html.match(/<script/g)).toHaveLength(1);
	});
});

describe("Claude, connected from before", () => {
	it("starts with exactly what permissions.ts allows, and no one else is there", async () => {
		const { connections, catalog } = await state();
		expect(connections).toHaveLength(1);
		expect(connections[0]).toMatchObject({ id: "claude", name: "Claude", kind: "signin", revoked: null });
		const allowed = catalog.flatMap((app: any) => app.areas.flatMap((area: any) => area.actions.filter((a: any) => a.allowed).map((a: any) => a.id)));
		expect(connections[0].actions).toEqual(allowed.sort());
		expect(connections[0].actions).toEqual(expect.arrayContaining(ALLOWED));
	});
});

describe("the passkey", () => {
	it("needs the setup code, and each code works once", async () => {
		expect((await makePasskey("wrong-wrong-wrong-wrong-wrong")).status).toBe(403);
		expect((await makePasskey("", { ...env, PANEL_SETUP_CODE: "" })).status).toBe(403);
		expect((await makePasskey("short", { ...env, PANEL_SETUP_CODE: "short" })).status).toBe(403);
		expect((await change({ type: "add", name: "Agent", days: 90 })).status).toBe(428);
		expect((await makePasskey()).status).toBe(200);
		expect((await makePasskey()).status).toBe(403);
		expect((await state()).passkeys).toHaveLength(1);
	});

	it("is asked for everything that gives access, and nothing that takes it away", async () => {
		await makePasskey();
		const { id } = await add();
		const version = (await state()).connections.find((c: any) => c.id === id).version;
		const wanted: Change = { type: "access", id, version, apps: ["solidtime"], actions: ["solidtime/list_time_entries"] };
		expect(await (await post("/api/prepare", { change: wanted })).json()).toMatchObject({ passkey: true });
		expect((await post("/api/change", { change: wanted, proof: null })).status).toBe(403);
		expect((await change(wanted)).status).toBe(200);
		const less: Change = { ...wanted, version: version + 1, actions: [] };
		expect(await (await post("/api/prepare", { change: less })).json()).toEqual({ passkey: false });
		expect((await post("/api/change", { change: less, proof: null })).status).toBe(200);
		expect((await post("/api/change", { change: { type: "add", name: "Sneaky", days: 90 }, proof: null })).status).toBe(403);
		expect((await post("/api/change", { change: { type: "revoke", id }, proof: null })).status).toBe(200);
	});

	it("covers one exact change, once, on this page, with a verified touch", async () => {
		await makePasskey();
		const wanted: Change = { type: "add", name: "Agent", days: 90 };
		const before = (await state()).connections.length;
		const ask = async () => ((await (await post("/api/prepare", { change: wanted })).json()) as any).challenge;
		const apply = async (proof: unknown, other: Change = wanted) => (await post("/api/change", { change: other, proof })).status;
		const other = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;

		expect(await apply(await prove(await ask()), { ...wanted, name: "Another" }), "another change").toBe(403);
		expect(await apply(await prove(await ask(), { flags: 0x01 })), "not verified").toBe(400);
		expect(await apply(await prove(await ask(), { flags: 0x04 })), "not present").toBe(400);
		expect(await apply(await prove(await ask(), { origin: "https://evil.example" })), "another page").toBe(400);
		expect(await apply(await prove(await ask(), { host: "evil.example" })), "another site").toBe(400);
		expect(await apply(await prove(await ask(), { key: other })), "another passkey").toBe(400);
		expect(await apply(await prove(await ask(), { type: "webauthn.create" })), "the wrong kind").toBe(400);
		expect(await apply({ ...(await prove(await ask())), id: "AAAA" }), "unknown").toBe(403);
		expect(await apply(await prove("made-up")), "a made-up question").toBe(403);
		expect((await state()).connections).toHaveLength(before);

		const proof = await prove(await ask());
		expect(await apply(proof)).toBe(200);
		expect(await apply(proof), "twice").toBe(403);
		expect((await state()).connections).toHaveLength(before + 1);
	});

	it("can't lose its last one", async () => {
		await makePasskey();
		expect((await change({ type: "remove-passkey", id: ID })).status).toBe(400);
	});
});

describe("an agent with a key", () => {
	beforeEach(async () => {
		await makePasskey();
	});

	it("starts with nothing, then sees and uses only what it was given", async () => {
		const { id, key } = await add();
		expect(key).toMatch(/^ap_[A-Za-z0-9_-]{43}$/);
		expect(await tools(key)).toEqual([]);
		expect((await allow(id, ["solidtime"], ["solidtime/get_account"])).status).toBe(200);
		expect(await tools(key)).toEqual(["solidtime_get_account"]);
		expect((await mcp(key, "tools/call", { name: "solidtime_get_account", arguments: {} })).result.isError).toBeFalsy();
		const before = appCalls.length;
		const refused = await mcp(key, "tools/call", { name: "solidtime_create_draft_invoice", arguments: {} });
		expect(refused.result?.isError ?? true).toBe(true);
		await mcp(key, "tools/call", { name: "github_list_my_commits", arguments: {} });
		await mcp(key, "tools/call", { name: "solidtime_delete_project", arguments: {} });
		await mcp(key, "tools/call", { name: "made_up", arguments: {} });
		expect(appCalls).toHaveLength(before);

		const log = (await (await get(`/api/activity?connection=${id}`)).json()) as any[];
		expect(log.map((e) => [e.action, e.outcome])).toEqual([
			["solidtime/delete_project", "code"], ["github/list_my_commits", "app"], ["solidtime/create_draft_invoice", "off"], ["solidtime/get_account", "ok"], [null, "change"], [null, "change"],
		]);
		expect(((await (await get(`/api/activity?connection=${id}&kind=refused`)).json()) as any[]).map((e) => e.outcome)).toEqual(["code", "app", "off"]);
	});

	it("loses everything with the next request when an app is switched off", async () => {
		const { id, key } = await add();
		await allow(id, ["solidtime", "github"], ["solidtime/get_account", "github/list_my_commits"]);
		expect(await tools(key)).toHaveLength(2);
		await allow(id, ["github"], ["solidtime/get_account", "github/list_my_commits"]);
		expect(await tools(key)).toEqual(["github_list_my_commits"]);
	});

	it("is refused once revoked or ended, and leaves Claude alone", async () => {
		const { id, key } = await add();
		await allow(id, ["solidtime"], ["solidtime/get_account"]);
		expect((await change({ type: "revoke", id })).status).toBe(200);
		expect((await mcp(key, "tools/list")).status).toBe(401);
		expect((await allow(id, ["solidtime"], ["solidtime/get_account"])).status).toBe(400);
		expect((await change({ type: "revoke", id })).status).toBe(400);

		const short = await add("Short", 30);
		expect((await mcp(short.key, "tools/list")).status).toBe(200);
		vi.useFakeTimers({ now: Date.now() + 31 * 864e5, toFake: ["Date"] });
		expect((await mcp(short.key, "tools/list")).status).toBe(401);
		vi.useRealTimers();
		expect((await state()).connections.find((c: any) => c.id === "claude").revoked).toBeNull();
	});

	it("can't guess a key, and its key is kept nowhere", async () => {
		const { key } = await add();
		expect((await mcp(`ap_${"A".repeat(43)}`, "tools/list")).status).toBe(401);
		expect((await mcp(key.slice(0, -1), "tools/list")).status).toBe(401);
		expect(JSON.stringify(await state()) + JSON.stringify(await (await get("/api/activity")).json())).not.toContain(key);
		expect(await control(env).holder(key)).toBeNull();
		expect(await control(env).holder(await hash(key))).toBeTruthy();
		// The key opens nothing on the owner's page.
		expect((await send(`${PANEL}/api/state`, { headers: { Authorization: `Bearer ${key}`, Cookie: `__Secure-panel=${key.slice(3)}` } })).status).toBe(401);
	});

	it("can never be given what permissions.ts refuses", async () => {
		const { id } = await add();
		for (const action of ["solidtime/delete_project", "solidtime/create_time_entry", "solidtime/made_up", "github/read_file", "constructor"]) {
			expect((await allow(id, ["solidtime"], [action])).status, action).toBe(403);
		}
		expect((await allow(id, ["made-up"], [])).status).toBe(403);
	});

	it("doesn't overwrite a change made somewhere else", async () => {
		const { id } = await add();
		const { version } = (await state()).connections.find((c: any) => c.id === id);
		const wanted: Change = { type: "access", id, version, apps: ["solidtime"], actions: ["solidtime/get_account"] };
		expect((await change(wanted)).status).toBe(200);
		expect((await change(wanted)).status).toBe(409);
	});

	it("refuses odd names and key lengths", async () => {
		for (const name of ["", " ", "x".repeat(41), "a\nb"]) expect((await change({ type: "add", name, days: 90 })).status, name).toBe(400);
		expect((await change({ type: "add", name: "Agent", days: 9999 })).status).toBe(400);
	});
});

describe("when the code changes", () => {
	it("forgets what is no longer allowed, so it starts off if it's allowed again", async () => {
		const { runInDurableObject, evictDurableObject } = (await import("cloudflare:test")) as any;
		const stub = control(env);
		await stub.state();
		await runInDurableObject(stub, async (_: Control, ctx: DurableObjectState) => {
			ctx.storage.sql.exec("INSERT INTO actions VALUES ('claude', 'solidtime/delete_project')");
		});
		await evictDurableObject(stub);
		expect((await stub.state()).connections[0]!.actions).not.toContain("solidtime/delete_project");
	});
});
