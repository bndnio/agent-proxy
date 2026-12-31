import { describe, expect, it, vi } from "vitest";
import { OWNER_GITHUB_ID } from "../../src/owner";
import html from "../../src/panel/page.html?raw";
import { internet, useFakeInternet } from "../helpers/internet";
import { browser, comeBack, get, jar, PANEL, post, send, signIn, SITE, start, state, useSignedInOwner } from "../helpers/owner";

useFakeInternet();
useSignedInOwner();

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

		internet.githubId = OWNER_GITHUB_ID + 1;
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
		for (const cookie of ["", "__Secure-panel=", `__Secure-panel=${"A".repeat(43)}`, browser.session.slice(0, -1), browser.session.replace("panel=", "panel-start=")]) {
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
			browser.session = await signIn();
			for (let minutes = 50; minutes < 720; minutes += 50) {
				at(minutes);
				expect((await get("/api/state")).status).toBe(200);
			}
			at(721);
			expect((await get("/api/state")).status, "twelve hours").toBe(401);
		} finally {
			vi.useRealTimers();
		}
		browser.session = await signIn();
		expect((await post("/api/sign-out", {})).headers.get("Set-Cookie")).toContain("Max-Age=0");
		expect((await get("/api/state")).status).toBe(401);
	});

	it("keeps agents and the page apart, both ways", async () => {
		// The page's browser.session opens nothing for agents, wherever it is put.
		const value = browser.session.split("=")[1]!;
		const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
		for (const headers of [{ Cookie: browser.session }, { Authorization: `Bearer ${value}` }, { Authorization: `Bearer ap_${value}` }] as Record<string, string>[]) {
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
		expect((await send(`${PANEL}/api/change`, { method: "POST", body: JSON.stringify(body), headers: { Cookie: browser.session, "Content-Type": "application/json" } })).status).toBe(403);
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
