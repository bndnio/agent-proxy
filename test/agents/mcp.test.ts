import { describe, expect, it, vi } from "vitest";
import { solidtime } from "../../src/services/solidtime";
import { accessToken, mcp } from "../helpers/claude";
import { API, ENTRY, internet, KEY, MEMBER, ORG, PERIOD, useFakeInternet } from "../helpers/internet";

vi.mock("../../src/services/solidtime/permissions", async (original) => (await import("../helpers/permissions")).switchedBy(await original(), (level) => level === "read"));
vi.mock("../../src/services/github/permissions", async (original) => (await import("../helpers/permissions")).switchedBy(await original(), () => false));
vi.mock("../../src/services/github_org/permissions", async (original) => (await import("../helpers/permissions")).switchedBy(await original(), () => false));

useFakeInternet();

describe("what an agent sees and can call", () => {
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

		internet.answers[`GET ${API}/organizations/${ORG}/time-entries`] = () =>
			Response.json({ data: [{ id: ENTRY, duration: 3600, user_id: "hidden", organization_id: "hidden" }], meta: { total: 1 } });
		const result = await mcp(token, "tools/call", { name: "solidtime_list_time_entries", arguments: PERIOD });
		expect(result.isError).toBeFalsy();
		expect(JSON.parse(result.content[0].text)).toEqual({ items: [{ id: ENTRY, duration: 3600 }], meta: { total: 1 } });

		const request = internet.toServices().at(-1)!;
		expect(request.url.searchParams.get("member_id")).toBe(MEMBER);
		expect(request.headers.get("Authorization")).toBe(`Bearer ${KEY}`);
		expect(request.redirect).toBe("manual");
	});

	it("refuses a switched-off operation without contacting solidtime", async () => {
		const token = await accessToken();
		const result = await mcp(token, "tools/call", { name: "solidtime_start_timer", arguments: { billable: true } });
		expect(result?.isError ?? true).toBe(true);
		expect(internet.toServices()).toHaveLength(0);
	});
});

describe("a service's key stays hidden", () => {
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
		internet.answers[`GET ${API}/organizations/${ORG}/tags`] = answer;
		const result = await mcp(token, "tools/call", { name: "solidtime_list_tags", arguments: {} });
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result)).not.toContain(KEY);
		expect(JSON.stringify(logged.map((l) => l.mock.calls))).not.toContain(KEY);
		expect(internet.calls.every((c) => c.url.host !== "evil.example")).toBe(true);
	});
});
