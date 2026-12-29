/**
 * Who may connect, what each connection may do, and what happened. One small database that is read
 * on every request from an agent, so a change counts from the next request.
 *
 * It can only divide up what permissions.ts allows. It never holds an app's key, or an agent's key:
 * only a fingerprint (SHA-256) of the agent's.
 */
import { DurableObject } from "cloudflare:workers";
import { APPS } from "./apps";
import { inCode } from "./gate";
import { type Env, SafeError } from "./types";
import { checkNewPasskey, checkProof, type Expected, hash, type NewPasskey, type Passkey, type Proof, random } from "./webauthn";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const KEEP_DAYS = 90;
/** Sign-ins from before connections existed are this one. */
export const FIRST = "claude";
export const KEY_FORM = /^ap_[A-Za-z0-9_-]{43}$/;
const KEY_DAYS = [30, 90, 365, 0];

/** Everything the owner can do on the page. */
export type Change =
	| { type: "access"; id: string; version: number; apps: string[]; actions: string[] }
	| { type: "add"; name: string; days: number }
	| { type: "revoke"; id: string }
	| { type: "remove-passkey"; id: string };
export type Outcome = "ok" | "failed" | "code" | "app" | "off" | "gone" | "change";
export type Opened = { name: string; apps: string[]; actions: string[] } | null;
type Row = Record<string, SqlStorageValue>;

const allowedInCode = () => new Set(APPS.flatMap((app) => Object.keys(app.operations).filter((name) => inCode(app, name)).map((name) => `${app.id}/${name}`)));

export class Control extends DurableObject<Env> {
	private sql = this.ctx.storage.sql;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.sql.exec(`
			CREATE TABLE IF NOT EXISTS connections (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, created INTEGER NOT NULL, used INTEGER, ends INTEGER, revoked INTEGER, version INTEGER NOT NULL DEFAULT 1);
			CREATE TABLE IF NOT EXISTS apps (connection TEXT, app TEXT, PRIMARY KEY (connection, app));
			CREATE TABLE IF NOT EXISTS actions (connection TEXT, action TEXT, PRIMARY KEY (connection, action));
			CREATE TABLE IF NOT EXISTS keys (hash TEXT PRIMARY KEY, connection TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, connection TEXT, action TEXT, outcome TEXT NOT NULL, detail TEXT);
			CREATE INDEX IF NOT EXISTS log_at ON log (at);
			CREATE TABLE IF NOT EXISTS passkeys (id TEXT PRIMARY KEY, public_key TEXT NOT NULL, alg INTEGER NOT NULL, counter INTEGER NOT NULL, created INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, github INTEGER NOT NULL, started INTEGER NOT NULL, seen INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS once (id TEXT PRIMARY KEY, about TEXT NOT NULL, expires INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT);
		`);
		ctx.storage.transactionSync(() => {
			const allowed = allowedInCode();
			// Claude was connected before this existed. It keeps what it could do then, and nothing more.
			if (!this.meta("started")) {
				this.sql.exec("INSERT INTO connections (id, name, kind, created) VALUES (?, 'Claude', 'signin', ?)", FIRST, Date.now());
				for (const action of allowed) {
					this.sql.exec("INSERT OR IGNORE INTO apps VALUES (?, ?)", FIRST, action.split("/")[0]!);
					this.sql.exec("INSERT INTO actions VALUES (?, ?)", FIRST, action);
				}
				this.setMeta("started", String(Date.now()));
			}
			// What the code stops allowing is forgotten, so allowing it again later starts it off everywhere.
			for (const { action } of this.all("SELECT DISTINCT action FROM actions")) {
				if (!allowed.has(action as string)) this.sql.exec("DELETE FROM actions WHERE action = ?", action as string);
			}
		});
	}

	private all = (query: string, ...values: SqlStorageValue[]): Row[] => this.sql.exec(query, ...values).toArray();
	private first = (query: string, ...values: SqlStorageValue[]): Row | undefined => this.all(query, ...values)[0];
	private meta = (name: string) => this.first("SELECT value FROM meta WHERE name = ?", name)?.value as string | undefined;
	private setMeta = (name: string, value: string) => this.sql.exec("INSERT OR REPLACE INTO meta VALUES (?, ?)", name, value);
	private log(connection: string | null, action: string | null, outcome: Outcome, detail?: object) {
		this.sql.exec("INSERT INTO log (at, connection, action, outcome, detail) VALUES (?, ?, ?, ?, ?)", Date.now(), connection, action, outcome, detail ? JSON.stringify(detail) : null);
	}
	private active(id: string): Row | undefined {
		const row = this.first("SELECT * FROM connections WHERE id = ?", id);
		return row && row.revoked === null && (row.ends === null || (row.ends as number) > Date.now()) ? row : undefined;
	}
	private appsOf = (id: string) => this.all("SELECT app FROM apps WHERE connection = ? ORDER BY app", id).map((row) => row.app as string);
	private actionsOf = (id: string) => this.all("SELECT action FROM actions WHERE connection = ? ORDER BY action", id).map((row) => row.action as string);

	// ---- For agents ----

	/** What a connection may do right now, or null when it was revoked, has ended or never existed. */
	open(id: string): Opened {
		const row = this.active(id);
		if (row) return { name: row.name as string, apps: this.appsOf(id), actions: this.actionsOf(id) };
		const last = this.first("SELECT at FROM log WHERE connection = ? AND outcome = 'gone' ORDER BY id DESC LIMIT 1", id);
		if (this.first("SELECT id FROM connections WHERE id = ?", id) && Date.now() - ((last?.at as number) ?? 0) > MINUTE) this.log(id, null, "gone");
		return null;
	}

	/** Which connection a key belongs to, by the key's fingerprint. */
	holder(keyHash: string): string | null {
		return (this.first("SELECT connection FROM keys WHERE hash = ?", keyHash)?.connection as string) ?? null;
	}

	/** Notes the action and how it ended. Never what was read or written. */
	record(id: string, action: string, outcome: Exclude<Outcome, "change" | "gone">) {
		this.log(id, action, outcome);
		this.sql.exec("UPDATE connections SET used = ? WHERE id = ?", Date.now(), id);
		const today = String(Math.floor(Date.now() / DAY));
		if (this.meta("tidied") !== today) {
			this.sql.exec("DELETE FROM log WHERE at < ?", Date.now() - KEEP_DAYS * DAY);
			this.setMeta("tidied", today);
		}
	}

	// ---- For signing in ----

	/** Connections that sign in, for the owner to choose from. */
	signInChoices() {
		return this.all("SELECT id, name FROM connections WHERE kind = 'signin' AND revoked IS NULL ORDER BY created") as { id: string; name: string }[];
	}

	/** Keeps something for ten minutes, to be taken once by whoever has the ID. */
	async hold(about: string): Promise<string> {
		const id = random();
		this.keepOnce(await hash(id), about);
		return id;
	}
	async take(id: string): Promise<string | null> {
		return this.takeOnce(await hash(id));
	}
	private keepOnce(id: string, about: string) {
		this.sql.exec("DELETE FROM once WHERE expires < ?", Date.now());
		this.sql.exec("INSERT INTO once VALUES (?, ?, ?)", id, about, Date.now() + 10 * MINUTE);
	}
	private takeOnce(id: string): string | null {
		const row = this.first("DELETE FROM once WHERE id = ? RETURNING about, expires", id);
		return row && (row.expires as number) > Date.now() ? (row.about as string) : null;
	}

	/** Ties a finished sign-in to a connection: one that exists, or a new one with nothing switched on. */
	signedIn(choice: { id: string } | { name: string }): string | null {
		if ("id" in choice) {
			if (this.active(choice.id)?.kind !== "signin") return null;
			this.log(choice.id, null, "change", { did: "signed in again" });
			return choice.id;
		}
		const id = random(9);
		this.sql.exec("INSERT INTO connections (id, name, kind, created) VALUES (?, ?, 'signin', ?)", id, goodName(choice.name), Date.now());
		this.log(id, null, "change", { did: "added" });
		return id;
	}

	// ---- For the owner's page ----

	/** Starts a session of the page. It ends after an hour without use, and after twelve in any case. */
	async startSession(githubId: number): Promise<string> {
		const session = random();
		const fingerprint = await hash(session);
		this.sql.exec("DELETE FROM sessions WHERE seen < ? OR started < ?", Date.now() - 60 * MINUTE, Date.now() - 720 * MINUTE);
		this.sql.exec("INSERT INTO sessions VALUES (?, ?, ?, ?)", fingerprint, githubId, Date.now(), Date.now());
		return session;
	}
	/** Whose session it is, by its fingerprint, or null when it has ended. */
	session(fingerprint: string): number | null {
		const row = this.first("SELECT github, started, seen FROM sessions WHERE hash = ?", fingerprint);
		const now = Date.now();
		if (!row || now - (row.seen as number) > 60 * MINUTE || now - (row.started as number) > 720 * MINUTE) return null;
		if (now - (row.seen as number) > MINUTE) this.sql.exec("UPDATE sessions SET seen = ? WHERE hash = ?", now, fingerprint);
		return row.github as number;
	}
	endSession(fingerprint: string) {
		this.sql.exec("DELETE FROM sessions WHERE hash = ?", fingerprint);
	}

	state() {
		return {
			connections: this.all("SELECT * FROM connections ORDER BY created").map((row) => ({
				...(row as { id: string; name: string; kind: "signin" | "key"; created: number; used: number | null; ends: number | null; revoked: number | null; version: number }),
				apps: this.appsOf(row.id as string),
				actions: this.actionsOf(row.id as string),
			})),
			passkeys: this.all("SELECT id, created FROM passkeys ORDER BY created") as { id: string; created: number }[],
		};
	}

	activity({ connection, kind, before }: { connection?: string; kind?: string; before?: number }) {
		const where = ["id < ?"];
		const values: SqlStorageValue[] = [before ?? Number.MAX_SAFE_INTEGER];
		if (connection) {
			where.push("connection = ?");
			values.push(connection);
		}
		if (kind === "refused") where.push("outcome IN ('code', 'app', 'off', 'gone')");
		if (kind === "changes") where.push("outcome = 'change'");
		return this.all(`SELECT * FROM log WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT 100`, ...values) as {
			id: number; at: number; connection: string | null; action: string | null; outcome: Outcome; detail: string | null;
		}[];
	}

	/** Checks a change and puts it in one fixed form. Throws when it isn't possible. */
	private plan(change: Change): { change: Change; needsPasskey: boolean; on: string[]; off: string[]; appsOn: string[]; appsOff: string[] } {
		const none = { on: [], off: [], appsOn: [], appsOff: [] };
		switch (change?.type) {
			case "access": {
				const row = this.active(change.id);
				if (!row) throw new SafeError("This connection isn't active any more.");
				if (row.version !== change.version) throw new SafeError("This connection was changed somewhere else. Load the page again.", 409);
				const allowed = allowedInCode();
				const apps = listOf(change.apps, (app) => APPS.some(({ id }) => id === app));
				const actions = listOf(change.actions, (action) => allowed.has(action));
				const [oldApps, oldActions] = [this.appsOf(change.id), this.actionsOf(change.id)];
				const more = (now: string[], old: string[]) => now.filter((one) => !old.includes(one));
				const parts = { on: more(actions, oldActions), off: more(oldActions, actions), appsOn: more(apps, oldApps), appsOff: more(oldApps, apps) };
				return { change: { type: "access", id: change.id, version: change.version, apps, actions }, needsPasskey: parts.on.length + parts.appsOn.length > 0, ...parts };
			}
			case "add":
				if (!KEY_DAYS.includes(change.days)) throw new SafeError("Choose how long the key lasts.");
				return { change: { type: "add", name: goodName(change.name), days: change.days }, needsPasskey: true, ...none };
			case "revoke": {
				const row = this.first("SELECT revoked FROM connections WHERE id = ?", String(change.id));
				if (!row || row.revoked !== null) throw new SafeError("This connection isn't active any more.");
				return { change: { type: "revoke", id: String(change.id) }, needsPasskey: false, ...none };
			}
			case "remove-passkey":
				if (!this.first("SELECT id FROM passkeys WHERE id = ?", String(change.id))) throw new SafeError("There is no such passkey.");
				if (this.all("SELECT id FROM passkeys").length < 2) throw new SafeError("Add another passkey before you remove this one.");
				return { change: { type: "remove-passkey", id: String(change.id) }, needsPasskey: true, ...none };
			default:
				throw new SafeError("There is no such change.");
		}
	}

	/** Says whether a change needs the passkey. If so, the question it returns is good for that exact change, once. */
	async prepare(wanted: Change): Promise<Answer<{ passkey: false } | { passkey: true; challenge: string; allow: string[] }>> {
		return answer(async () => {
			const { change, needsPasskey } = this.plan(wanted);
			if (!needsPasskey) return { passkey: false };
			const allow = this.all("SELECT id FROM passkeys").map((row) => row.id as string);
			if (allow.length === 0) throw new SafeError("Add your passkey first.", 428);
			const challenge = random();
			this.keepOnce(challenge, `change:${await hash(JSON.stringify(change))}`);
			return { passkey: true, challenge, allow };
		});
	}

	async apply(wanted: Change, proof: (Proof & { challenge: string }) | null, page: Omit<Expected, "challenge">): Promise<Answer<{ id: string; key?: string }>> {
		return answer(async () => {
			const first = this.plan(wanted);
			if (first.needsPasskey) await this.checkPasskey(proof, `change:${await hash(JSON.stringify(first.change))}`, page);
			const key = `ap_${random()}`;
			const keyHash = await hash(key);
			// Checked again, because something else may have happened while the passkey was checked. From here on nothing waits.
			const { change, needsPasskey, on, off, appsOn, appsOff } = this.plan(wanted);
			if (needsPasskey && !first.needsPasskey) throw new SafeError("This connection was changed somewhere else. Load the page again.", 409);
			return this.ctx.storage.transactionSync(() => {
				switch (change.type) {
					case "access":
						for (const app of appsOff) this.sql.exec("DELETE FROM apps WHERE connection = ? AND app = ?", change.id, app);
						for (const app of appsOn) this.sql.exec("INSERT INTO apps VALUES (?, ?)", change.id, app);
						for (const action of off) this.sql.exec("DELETE FROM actions WHERE connection = ? AND action = ?", change.id, action);
						for (const action of on) this.sql.exec("INSERT INTO actions VALUES (?, ?)", change.id, action);
						this.sql.exec("UPDATE connections SET version = version + 1 WHERE id = ?", change.id);
						if (on.length + off.length + appsOn.length + appsOff.length) this.log(change.id, null, "change", { did: "access", on, off, appsOn, appsOff });
						return { id: change.id };
					case "add": {
						const id = random(9);
						this.sql.exec("INSERT INTO connections (id, name, kind, created, ends) VALUES (?, ?, 'key', ?, ?)", id, change.name, Date.now(), change.days ? Date.now() + change.days * DAY : null);
						this.sql.exec("INSERT INTO keys VALUES (?, ?)", keyHash, id);
						this.log(id, null, "change", { did: "added" });
						return { id, key };
					}
					case "revoke":
						this.sql.exec("UPDATE connections SET revoked = ?, version = version + 1 WHERE id = ?", Date.now(), change.id);
						this.sql.exec("DELETE FROM apps WHERE connection = ?", change.id);
						this.sql.exec("DELETE FROM actions WHERE connection = ?", change.id);
						this.log(change.id, null, "change", { did: "revoked" });
						return { id: change.id };
					case "remove-passkey":
						this.sql.exec("DELETE FROM passkeys WHERE id = ?", change.id);
						this.log(null, null, "change", { did: "passkey removed" });
						return { id: change.id };
				}
			});
		});
	}

	private async checkPasskey(proof: (Proof & { challenge: string }) | null, about: string, page: Omit<Expected, "challenge">) {
		if (!proof || typeof proof.challenge !== "string" || typeof proof.id !== "string") throw new SafeError("This needs your passkey.", 403);
		// Taken before anything else, so one question never works twice.
		if (this.takeOnce(proof.challenge) !== about) throw new SafeError("That passkey question has ended. Try again.", 403);
		const row = this.first("SELECT id, public_key AS publicKey, alg, counter FROM passkeys WHERE id = ?", proof.id);
		if (!row) throw new SafeError("This page doesn't know that passkey.", 403);
		const counter = await checkProof(proof, row as unknown as Passkey, { ...page, challenge: proof.challenge });
		this.sql.exec("UPDATE passkeys SET counter = ? WHERE id = ?", counter, proof.id);
	}

	/** A passkey can only be added with a setup code from Cloudflare, and each code works once. */
	async startPasskey(codeHash: string): Promise<Answer<{ challenge: string; known: string[] }>> {
		return answer(async () => {
			if (this.meta(`code:${codeHash}`)) throw new SafeError("That setup code was already used. Put a new one in Cloudflare.", 403);
			const challenge = random();
			this.keepOnce(challenge, `passkey:${codeHash}`);
			return { challenge, known: this.all("SELECT id FROM passkeys").map((row) => row.id as string) };
		});
	}
	async finishPasskey(codeHash: string, challenge: string, made: NewPasskey, page: Omit<Expected, "challenge">): Promise<Answer<{ id: string }>> {
		return answer(async () => {
			if (this.takeOnce(String(challenge)) !== `passkey:${codeHash}`) throw new SafeError("That passkey question has ended. Try again.", 403);
			const passkey = await checkNewPasskey(made, { ...page, challenge });
			return this.ctx.storage.transactionSync(() => {
				if (this.meta(`code:${codeHash}`)) throw new SafeError("That setup code was already used. Put a new one in Cloudflare.", 403);
				if (this.first("SELECT id FROM passkeys WHERE id = ?", passkey.id)) throw new SafeError("That passkey is already here.");
				this.setMeta(`code:${codeHash}`, String(Date.now()));
				this.sql.exec("INSERT INTO passkeys VALUES (?, ?, ?, ?, ?)", passkey.id, passkey.publicKey, passkey.alg, passkey.counter, Date.now());
				this.log(null, null, "change", { did: "passkey added" });
				return { id: passkey.id };
			});
		});
	}
}

/** Errors lose their type on the way out of a Durable Object, so they travel as values. */
export type Answer<T> = { ok: true; value: T } | { ok: false; message: string; status: number };
async function answer<T>(work: () => Promise<T>): Promise<Answer<T>> {
	try {
		return { ok: true, value: await work() };
	} catch (error) {
		if (error instanceof SafeError) return { ok: false, message: error.message, status: error.status ?? 400 };
		console.error("control failed");
		return { ok: false, message: "Something went wrong. Nothing was changed.", status: 500 };
	}
}

function goodName(name: unknown): string {
	const text = typeof name === "string" ? name.trim() : "";
	if (text.length < 1 || text.length > 40 || /\p{Cc}/u.test(text)) throw new SafeError("Give it a name of up to 40 letters.");
	return text;
}

function listOf(values: unknown, known: (value: string) => boolean): string[] {
	if (!Array.isArray(values) || values.length > 1000) throw new SafeError("That can't be read.");
	for (const value of values) if (typeof value !== "string" || !known(value)) throw new SafeError("permissions.ts doesn't allow that.", 403);
	return [...new Set(values as string[])].sort();
}

/** There is one, for the whole proxy. */
export const control = (env: Env) => env.CONTROL.get(env.CONTROL.idFromName("control"));
