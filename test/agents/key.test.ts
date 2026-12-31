import { beforeEach, describe, expect, it, vi } from "vitest";
import { hash } from "../../src/shared/crypto";
import { type Change, store } from "../../src/store";
import { internet, useFakeInternet } from "../helpers/internet";
import { add, allow, change, env, get, makePasskey, mcp, PANEL, send, state, tools, useSignedInOwner } from "../helpers/owner";

useFakeInternet();
useSignedInOwner();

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
		const before = internet.toServices().length;
		const refused = await mcp(key, "tools/call", { name: "solidtime_create_draft_invoice", arguments: {} });
		expect(refused.result?.isError ?? true).toBe(true);
		await mcp(key, "tools/call", { name: "github_list_my_commits", arguments: {} });
		await mcp(key, "tools/call", { name: "solidtime_delete_project", arguments: {} });
		await mcp(key, "tools/call", { name: "made_up", arguments: {} });
		expect(internet.toServices()).toHaveLength(before);

		const log = (await (await get(`/api/activity?connection=${id}`)).json()) as any[];
		expect(log.map((e) => [e.action, e.outcome])).toEqual([
			["solidtime/delete_project", "code"], ["github/list_my_commits", "service"], ["solidtime/create_draft_invoice", "off"], ["solidtime/get_account", "ok"], [null, "change"], [null, "change"],
		]);
		expect(((await (await get(`/api/activity?connection=${id}&kind=refused`)).json()) as any[]).map((e) => e.outcome)).toEqual(["code", "service", "off"]);
	});

	it("loses everything with the next request when a service is switched off", async () => {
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
		expect(await store(env).holder(key)).toBeNull();
		expect(await store(env).holder(await hash(key))).toBeTruthy();
		// The key opens nothing on the owner's page.
		expect((await send(`${PANEL}/api/state`, { headers: { Authorization: `Bearer ${key}`, Cookie: `__Secure-panel=${key.slice(3)}` } })).status).toBe(401);
	});

	it("can never be given what permissions.ts refuses", async () => {
		const { id } = await add();
		for (const action of ["solidtime/delete_project", "solidtime/start_timer", "solidtime/made_up", "github/read_file", "constructor"]) {
			expect((await allow(id, ["solidtime"], [action])).status, action).toBe(403);
		}
		expect((await allow(id, ["made-up"], [])).status).toBe(403);
	});

	it("doesn't overwrite a change made somewhere else", async () => {
		const { id } = await add();
		const { version } = (await state()).connections.find((c: any) => c.id === id);
		const wanted: Change = { type: "access", id, version, services: ["solidtime"], actions: ["solidtime/get_account"] };
		expect((await change(wanted)).status).toBe(200);
		expect((await change(wanted)).status).toBe(409);
	});

	it("refuses odd names and key lengths", async () => {
		for (const name of ["", " ", "x".repeat(41), "a\nb"]) expect((await change({ type: "add", name, days: 90 })).status, name).toBe(400);
		expect((await change({ type: "add", name: "Agent", days: 9999 })).status).toBe(400);
	});
});
