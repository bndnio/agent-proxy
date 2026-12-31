/**
 * The owner's live database was made when services were still called apps. This makes one like it,
 * with the statements of that time, and reads it with the code of today. Don't update the statements.
 */
import { env as testEnv } from "cloudflare:workers";
import { expect, it } from "vitest";
import type { Env } from "../../src/env";
import { hash } from "../../src/shared/crypto";
import { type Control, store } from "../../src/store";

const env = testEnv as unknown as Env;
const TABLES = `
	CREATE TABLE connections (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, created INTEGER NOT NULL, used INTEGER, ends INTEGER, revoked INTEGER, version INTEGER NOT NULL DEFAULT 1);
	CREATE TABLE apps (connection TEXT, app TEXT, PRIMARY KEY (connection, app));
	CREATE TABLE actions (connection TEXT, action TEXT, PRIMARY KEY (connection, action));
	CREATE TABLE keys (hash TEXT PRIMARY KEY, connection TEXT NOT NULL);
	CREATE TABLE log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, connection TEXT, action TEXT, outcome TEXT NOT NULL, detail TEXT);
	CREATE INDEX log_at ON log (at);
	CREATE TABLE passkeys (id TEXT PRIMARY KEY, public_key TEXT NOT NULL, alg INTEGER NOT NULL, counter INTEGER NOT NULL, created INTEGER NOT NULL);
	CREATE TABLE sessions (hash TEXT PRIMARY KEY, github INTEGER NOT NULL, started INTEGER NOT NULL, seen INTEGER NOT NULL);
	CREATE TABLE once (id TEXT PRIMARY KEY, about TEXT NOT NULL, expires INTEGER NOT NULL);
	CREATE TABLE meta (name TEXT PRIMARY KEY, value TEXT);
`;
const now = Date.now();
const ACCESS = JSON.stringify({ did: "access", on: ["solidtime/get_account"], off: [], appsOn: ["solidtime"], appsOff: ["github"] });

it("keeps connections, keys, passkeys, sessions and activity from before, and goes on writing them the same way", async () => {
	const { runInDurableObject, evictDurableObject } = (await import("cloudflare:test")) as any;
	const inside = <T>(work: (sql: SqlStorage) => T): Promise<T> => runInDurableObject(store(env), (_: Control, ctx: DurableObjectState) => work(ctx.storage.sql));
	const rows = (query: string) => inside((sql) => sql.exec(query).toArray());
	const [session, key] = [await hash("session"), await hash("key")];
	await inside((sql) => {
		for (const { name } of sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").toArray()) sql.exec(`DROP TABLE "${name}"`);
		sql.exec(TABLES);
		sql.exec("INSERT INTO meta VALUES ('started', '1')");
		sql.exec("INSERT INTO connections VALUES ('claude', 'Claude', 'signin', 1, 2, NULL, NULL, 7), ('agent', 'Agent', 'key', 2, NULL, NULL, NULL, 1)");
		sql.exec("INSERT INTO apps VALUES ('claude', 'solidtime'), ('claude', 'github')");
		sql.exec("INSERT INTO actions VALUES ('claude', 'solidtime/get_account'), ('claude', 'github/list_my_commits')");
		sql.exec("INSERT INTO keys VALUES (?, 'agent')", key);
		sql.exec("INSERT INTO passkeys VALUES ('AAAA', 'BBBB', -7, 0, 3)");
		sql.exec("INSERT INTO sessions VALUES (?, 4242, ?, ?)", session, now, now);
		sql.exec("INSERT INTO log (at, connection, action, outcome, detail) VALUES (?, 'claude', NULL, 'change', ?), (?, 'agent', 'github/list_my_commits', 'app', NULL)", now, ACCESS, now);
	});
	await evictDurableObject(store(env));

	expect(await store(env).open("claude")).toEqual({ name: "Claude", services: ["github", "solidtime"], actions: ["github/list_my_commits", "solidtime/get_account"] });
	expect(await store(env).open("agent")).toEqual({ name: "Agent", services: [], actions: [] });
	expect(await store(env).holder(key)).toBe("agent");
	expect(await store(env).session(session)).toBe(4242);
	expect((await store(env).state()).passkeys).toEqual([{ id: "AAAA", created: 3 }]);
	expect(await store(env).activity({})).toMatchObject([
		{ connection: "agent", action: "github/list_my_commits", outcome: "service", detail: null },
		{ connection: "claude", outcome: "change", detail: { did: "access", on: ["solidtime/get_account"], off: [], servicesOn: ["solidtime"], servicesOff: ["github"] } },
	]);
	expect(await store(env).activity({ kind: "refused" })).toHaveLength(1);

	// New lines are written with the old words, so the version before this one could still read them.
	await store(env).record("agent", "solidtime/get_account", "service");
	await store(env).apply({ type: "access", id: "claude", version: 7, services: ["github"], actions: ["solidtime/get_account"] }, null, { origin: "", host: "" });
	expect(await rows("SELECT outcome, detail FROM log ORDER BY id DESC LIMIT 2")).toEqual([
		{ outcome: "change", detail: JSON.stringify({ did: "access", on: [], off: ["github/list_my_commits"], appsOn: [], appsOff: ["solidtime"] }) },
		{ outcome: "app", detail: null },
	]);
	expect(await rows("SELECT app FROM apps WHERE connection = 'claude'")).toEqual([{ app: "github" }]);
});
