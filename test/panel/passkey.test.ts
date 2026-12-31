import { describe, expect, it } from "vitest";
import type { Change } from "../../src/store";
import { useFakeInternet } from "../helpers/internet";
import { add, change, env, ID, makePasskey, post, prove, state, useSignedInOwner } from "../helpers/owner";

useFakeInternet();
useSignedInOwner();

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
		const wanted: Change = { type: "access", id, version, services: ["solidtime"], actions: ["solidtime/list_time_entries"] };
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
