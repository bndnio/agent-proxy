import { describe, expect, it } from "vitest";
import { type Control, store } from "../../src/store";
import { useFakeInternet } from "../helpers/internet";
import { env, state, useSignedInOwner } from "../helpers/owner";

useFakeInternet();
useSignedInOwner();

const ALLOWED = ["solidtime/create_draft_invoice", "solidtime/get_account", "solidtime/list_time_entries", "github/list_my_commits"];

describe("Claude, connected from before", () => {
	it("starts with exactly what permissions.ts allows, and no one else is there", async () => {
		const { connections, catalog } = await state();
		expect(connections).toHaveLength(1);
		expect(connections[0]).toMatchObject({ id: "claude", name: "Claude", kind: "signin", revoked: null });
		const allowed = catalog.flatMap((service: any) => service.areas.flatMap((area: any) => area.actions.filter((a: any) => a.allowed).map((a: any) => a.id)));
		expect(connections[0].actions).toEqual(allowed.sort());
		expect(connections[0].actions).toEqual(expect.arrayContaining(ALLOWED));
	});
});

describe("when the code changes", () => {
	it("forgets what is no longer allowed, so it starts off if it's allowed again", async () => {
		const { runInDurableObject, evictDurableObject } = (await import("cloudflare:test")) as any;
		const stub = store(env);
		await stub.state();
		await runInDurableObject(stub, async (_: Control, ctx: DurableObjectState) => {
			ctx.storage.sql.exec("INSERT INTO actions VALUES ('claude', 'solidtime/delete_project')");
		});
		await evictDurableObject(stub);
		expect((await stub.state()).connections[0]!.actions).not.toContain("solidtime/delete_project");
	});
});
