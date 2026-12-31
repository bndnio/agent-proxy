import { describe, expect, it } from "vitest";
import type { Env } from "../../src/env";
import { runOperation } from "../../src/gate";
import { type Access, whyNot } from "../../src/gate/permission";
import type { Level, Permissions, Service } from "../../src/services/service";
import { solidtime } from "../../src/services/solidtime";
import { internet, KEYS, PERIOD, useFakeInternet } from "../helpers/internet";
import { allowing, allowingEverything, run, withSwitches } from "../helpers/permissions";

useFakeInternet();

describe("the gate", () => {
	it("refuses unless the permission is exactly true, in the right place", async () => {
		const placed = (area: string, level: Level, name: string): Service => ({ ...solidtime, permissions: { enabled: true, actions: { [area]: { [level]: { [name]: true } } }, settings: {} } });
		const refused: [string, Service][] = [
			["delete_everything", placed("time", "delete", "delete_everything")],
			["constructor", placed("time", "read", "constructor")],
			["get_account", { ...solidtime, permissions: undefined as unknown as Permissions }],
			["get_account", allowing(solidtime)],
			["get_account", allowing(solidtime, "list_tags")],
			["get_account", withSwitches(solidtime, { get_account: false })],
			["get_account", withSwitches(solidtime, { get_account: "true" })],
			["get_account", withSwitches(solidtime, { get_account: true }, { enabled: false })],
			["get_account", withSwitches(solidtime, { get_account: true }, { enabled: "true" as unknown as boolean })],
			["delete_tag", placed("projects", "write", "delete_tag")], // the wrong level
			["delete_tag", placed("time", "delete", "delete_tag")], // the wrong area
			["create_time_entry", placed("time", "read", "create_time_entry")],
		];
		for (const [name, service] of refused) {
			await expect(run(service, name, { ...PERIOD, billable: true }), name).rejects.toThrow("Refused");
		}
		expect(internet.calls).toHaveLength(0);
	});

	it("needs the owner's page to allow it too, both the service and the action", async () => {
		const service = allowing(solidtime, "get_account");
		const access = (services: string[], actions: string[]): Access => ({ services: new Set(services), actions: new Set(actions) });
		expect(whyNot(service, "list_tags", access(["solidtime"], ["solidtime/list_tags"]))).toBe("code");
		expect(whyNot(service, "get_account", access([], ["solidtime/get_account"]))).toBe("service");
		expect(whyNot(service, "get_account", access(["solidtime"], ["github/get_account"]))).toBe("off");
		expect(whyNot(service, "get_account", access(["solidtime"], ["solidtime/get_account"]))).toBeNull();
		await expect(runOperation(service, "get_account", {}, KEYS, access(["solidtime"], []))).rejects.toThrow("Refused");
		expect(internet.calls).toHaveLength(0);
	});

	it("keeps services apart: each gets only its own permissions and its own key", async () => {
		const other = allowingEverything({
			...solidtime, id: "other", title: "Other", baseUrl: "https://other.example", secret: "OTHER_KEY",
			prepare: { routes: [], run: async () => ({}) },
			operations: {
				look: { ...solidtime.operations.list_tags!, routes: ["GET /things"], run: (_, call) => call("GET /things") },
				reach: { ...solidtime.operations.list_tags!, routes: ["GET /things"], run: (_, call) => call("GET /secrets") },
			},
		});
		const keys = { ...KEYS, OTHER_KEY: "other-key" } as Env;
		internet.answers["GET https://other.example/things"] = () => Response.json({ fine: true });
		expect(await run(other, "look", {}, keys)).toEqual({ fine: true });
		expect(internet.calls.at(-1)!.headers.get("Authorization")).toBe("Bearer other-key");
		await expect(run(other, "reach", {}, keys)).rejects.toThrow("Refused");
		await expect(run(other, "look", {})).rejects.toThrow("has not been added");
		expect(internet.calls).toHaveLength(1);
	});

	it("says so when the key has not been added", async () => {
		await expect(run(allowingEverything(solidtime), "list_tags", {}, {} as Env)).rejects.toThrow("has not been added");
	});
});
