/** Holds each permissions.ts, in every service's folder, against the code beside it. */
import { describe, expect, it } from "vitest";
import { SERVICES } from "../../src/services";
import { type Level, LEVELS, MARKS, type Permissions, type Service } from "../../src/services/service";
import { solidtime } from "../../src/services/solidtime";

// Vite fills these in from the folders themselves, so a new service is checked without being named here.
const files = import.meta.glob<{ PERMISSIONS: Permissions }>("../../src/services/*/permissions.ts", { eager: true });
const texts = import.meta.glob<string>("../../src/services/*/permissions.ts", { eager: true, query: "?raw", import: "default" });
const code = Object.keys(import.meta.glob("../../src/services/*/*.ts"));
const at = (id: string, file = "permissions") => `../../src/services/${id}/${file}.ts`;

/** What a reading operation may use: GET, or fixed questions where the service needs them. */
const readOnly = ({ readQueries }: Service) => (readQueries ? /^(GET \/|POST \/graphql$)/ : /^GET \//);

describe("every service", () => {
	it("has a folder with its id as the name, and goes by the permissions.ts in it", () => {
		expect(Object.keys(files).sort()).toEqual(SERVICES.map(({ id }) => at(id)).sort());
		expect([...new Set(code.map((path) => path.split("/").at(-2)!))].sort()).toEqual(SERVICES.map(({ id }) => id).sort());
		for (const service of SERVICES) expect(service.permissions, service.id).toBe(files[at(service.id)]!.PERMISSIONS);
	});

	it("has a file for each of its areas, unless it shares another service's code", () => {
		for (const { id, areas } of SERVICES.filter(({ id }) => id !== "github_org")) {
			for (const area of Object.keys(areas)) expect(code).toContain(at(id, area));
		}
	});

	it("has a switch for each action, in the same area and level, and none without code", () => {
		for (const { id, permissions, areas, operations } of SERVICES) {
			expect(Object.keys(permissions.actions).sort(), id).toEqual(Object.keys(areas).sort());
			for (const area of Object.keys(areas)) {
				const own = permissions.actions[area]!;
				expect(Object.keys(LEVELS)).toEqual(expect.arrayContaining(Object.keys(own)));
				for (const level of Object.keys(LEVELS) as Level[]) {
					const names = Object.entries(operations).filter(([, o]) => o.area === area && o.level === level).map(([name]) => name);
					expect(Object.keys(own[level] ?? {}).sort(), `${id} ${area} ${level}`).toEqual(names.sort());
				}
			}
		}
	});

	it("warns about the same things beside a switch as in the code", () => {
		for (const { id, operations } of SERVICES) {
			let checked = 0;
			for (const line of texts[at(id)]!.split("\n")) {
				const [, name, comment = ""] = line.match(/^\t{4}(\w+): (?:true|false),(?:\s*\/\/ (.*))?$/) ?? [];
				if (!name) continue;
				const shown = comment.match(/^[A-Z]{4,}(, [A-Z]{4,})*(?=\.|$)/)?.[0].split(", ") ?? [];
				expect(shown, `${id} ${name}`).toEqual([...(operations[name]!.marks ?? [])]);
				checked++;
			}
			expect(checked, id).toBe(Object.keys(operations).length);
			// The words are explained at the top of the same file.
			const used = new Set(Object.values(operations).flatMap(({ marks = [] }) => marks));
			for (const mark of Object.keys(MARKS)) expect(new RegExp(`^ \\*   ${mark} `, "m").test(texts[at(id)]!), `${id} ${mark}`).toBe(used.has(mark as never));
		}
	});

	it("gives reading no way to change anything", () => {
		for (const service of SERVICES) {
			for (const { level, routes } of Object.values(service.operations)) {
				if (level === "read") for (const route of routes) expect(route).toMatch(readOnly(service));
			}
			for (const route of service.prepare.routes) expect(route).toMatch(readOnly(service));
			for (const query of service.readQueries ?? []) expect(query).toMatch(/^query (?!.*(mutation|subscription))/s);
		}
	});
});

describe("solidtime", () => {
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
});
