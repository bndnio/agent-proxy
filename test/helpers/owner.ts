/** Does what the owner does on the page: signs in, uses a passkey and makes changes. Also calls as an agent with a key. */
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env as testEnv } from "cloudflare:workers";
import { beforeAll, beforeEach, expect } from "vitest";
import type { Env } from "../../src/env";
import worker from "../../src/index";
import { sha256, toBase64Url } from "../../src/shared/crypto";
import type { Change } from "../../src/store";

export const SITE = "https://agent-proxy.example.com";
export const PANEL = `${SITE}/panel`;
const CODE = "a-made-up-setup-code-1234";
export const env = {
	...(testEnv as object), PANEL_SETUP_CODE: CODE, GITHUB_CLIENT_ID: "test-client", GITHUB_CLIENT_SECRET: "test-secret",
	REGISTER_LIMITER: { limit: async () => ({ success: true }) },
} as unknown as Env;

let passkey: CryptoKeyPair;
beforeAll(async () => {
	passkey = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
});
/** The page's session, as a cookie. */
export const browser = { session: "" };
/** Starts each test signed in to the page. */
export const useSignedInOwner = () => beforeEach(async () => { browser.session = await signIn(); });

// ---- Signing in to the page ----
export async function send(url: string, init?: RequestInit, using: Env = env): Promise<Response> {
	const ctx = createExecutionContext();
	const response = await worker.fetch(new Request(url, { redirect: "manual", ...init }) as never, using, ctx);
	await waitOnExecutionContext(ctx);
	return response;
}
export const jar = (response: Response) => response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
export async function start() {
	const response = await send(`${PANEL}/sign-in`, { method: "POST", headers: { Origin: SITE } });
	return { response, cookie: jar(response), to: new URL(response.headers.get("Location")!) };
}
export const comeBack = (state: string, cookie: string) => send(`${SITE}/callback?code=gh-code&state=${encodeURIComponent(state)}`, { headers: { Cookie: cookie } });
export async function signIn(): Promise<string> {
	const { cookie, to } = await start();
	const back = await comeBack(to.searchParams.get("state")!, cookie);
	expect(back.status).toBe(200);
	return back.headers.getSetCookie().find((c) => c.startsWith("__Secure-panel="))!.split(";")[0]!;
}
export const get = async (path: string, cookie = browser.session) => send(PANEL + path, { headers: { Cookie: cookie } });
export const post = async (path: string, body: unknown, headers: Record<string, string> = {}, using = env) =>
	send(PANEL + path, { method: "POST", body: JSON.stringify(body), headers: { Cookie: browser.session, "Content-Type": "application/json", Origin: SITE, ...headers } }, using);
export const state = async () => (await (await get("/api/state")).json()) as any;

// ---- A passkey ----
export const ID = toBase64Url(new TextEncoder().encode("test-passkey"));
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
export async function prove(challenge: string, { flags = 0x05, host, origin, key = passkey, type = "webauthn.get" }: { flags?: number; host?: string; origin?: string; key?: CryptoKeyPair; type?: string } = {}) {
	const clientData = client(type, challenge, origin);
	const authenticatorData = await data(flags, host);
	const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.privateKey, bytes(authenticatorData, await sha256(clientData))));
	return { challenge, id: ID, clientData: toBase64Url(clientData), authenticatorData: toBase64Url(authenticatorData), signature: toBase64Url(der(raw)) };
}
export async function makePasskey(code = CODE, using = env) {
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
export async function change(wanted: Change, how?: Parameters<typeof prove>[1]): Promise<Response> {
	const plan = await post("/api/prepare", { change: wanted });
	if (!plan.ok) return plan;
	const { passkey: needed, challenge } = (await plan.json()) as any;
	return post("/api/change", { change: wanted, proof: needed ? await prove(challenge, how) : null });
}
export const add = async (name = "Coding agent", days = 90) => (await (await change({ type: "add", name, days })).json()) as { id: string; key: string };
export const allow = async (id: string, services: string[], actions: string[]) => {
	const { version } = (await state()).connections.find((c: any) => c.id === id);
	return change({ type: "access", id, version, services, actions });
};
export async function mcp(key: string, method: string, params: unknown = {}, using = env) {
	const response = await send(`${SITE}/mcp`, {
		method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	}, using);
	const text = await response.text();
	if (response.status !== 200) return { status: response.status };
	return { status: 200, ...JSON.parse(text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))!.slice(5)) };
}
export const tools = async (key: string) => (await mcp(key, "tools/list")).result.tools.map((t: any) => t.name).sort();
