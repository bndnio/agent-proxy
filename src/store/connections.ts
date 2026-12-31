/** Who may connect, and what each connection may use. A connection is one agent: a sign-in, or a key. */
import { random } from "../shared/crypto";
import { SafeError } from "../shared/errors";
import type { Activity } from "./activity";
import type { Database, Row } from "./database";
import { DAY } from "./times";

/** Sign-ins from before connections existed are this one. */
export const FIRST = "claude";
export const KEY_FORM = /^ap_[A-Za-z0-9_-]{43}$/;

export type Opened = { name: string; services: string[]; actions: string[] } | null;
export interface AccessLists {
	services: string[];
	/** As "service/operation". */
	actions: string[];
}
export interface Connection extends AccessLists {
	id: string;
	name: string;
	kind: "signin" | "key";
	created: number;
	used: number | null;
	ends: number | null;
	revoked: number | null;
	version: number;
}

export class Connections {
	constructor(
		private db: Database,
		private activity: Activity,
	) {}

	/** Brings the stored access in line with what the code allows now. */
	matchCode(allowed: ReadonlySet<string>) {
		// Claude was connected before this existed. It keeps what it could do then, and nothing more.
		if (!this.db.fact("started")) {
			this.db.run("INSERT INTO connections (id, name, kind, created) VALUES (?, 'Claude', 'signin', ?)", FIRST, Date.now());
			for (const action of allowed) {
				this.db.run("INSERT OR IGNORE INTO apps VALUES (?, ?)", FIRST, action.split("/")[0]!);
				this.db.run("INSERT INTO actions VALUES (?, ?)", FIRST, action);
			}
			this.db.setFact("started", String(Date.now()));
		}
		// What the code stops allowing is forgotten, so allowing it again later starts it off everywhere.
		for (const { action } of this.db.all("SELECT DISTINCT action FROM actions")) {
			if (!allowed.has(action as string)) this.db.run("DELETE FROM actions WHERE action = ?", action as string);
		}
	}

	access = (id: string): AccessLists => ({
		services: this.db.all("SELECT app FROM apps WHERE connection = ? ORDER BY app", id).map((row) => row.app as string),
		actions: this.db.all("SELECT action FROM actions WHERE connection = ? ORDER BY action", id).map((row) => row.action as string),
	});
	list = (): Connection[] => this.db.all("SELECT * FROM connections ORDER BY created").map((row) => ({ ...(row as unknown as Connection), ...this.access(row.id as string) }));
	find = (id: string): Row | undefined => this.db.first("SELECT * FROM connections WHERE id = ?", id);
	/** The connection, unless it was revoked or has ended. */
	active(id: string): Row | undefined {
		const row = this.find(id);
		return row && row.revoked === null && (row.ends === null || (row.ends as number) > Date.now()) ? row : undefined;
	}

	// ---- Agents ----

	/** What a connection may do right now, or null when it was revoked, has ended or never existed. */
	open(id: string): Opened {
		const row = this.active(id);
		if (row) return { name: row.name as string, ...this.access(id) };
		if (this.find(id)) this.activity.noteGone(id);
		return null;
	}
	/** Which connection a key belongs to, by the key's fingerprint. */
	holder = (keyHash: string): string | null => (this.db.first("SELECT connection FROM keys WHERE hash = ?", keyHash)?.connection as string) ?? null;
	used = (id: string) => this.db.run("UPDATE connections SET used = ? WHERE id = ?", Date.now(), id);

	// ---- Signing in ----

	/** Connections that sign in, for the owner to choose from. */
	signInChoices = () => this.db.all("SELECT id, name FROM connections WHERE kind = 'signin' AND revoked IS NULL ORDER BY created") as { id: string; name: string }[];
	/** Ties a finished sign-in to a connection: one that exists, or a new one with nothing switched on. */
	signedIn(choice: { id: string } | { name: string }): string | null {
		if ("id" in choice) {
			if (this.active(choice.id)?.kind !== "signin") return null;
			this.activity.note(choice.id, null, "change", { did: "signed in again" });
			return choice.id;
		}
		const id = random(9);
		this.db.run("INSERT INTO connections (id, name, kind, created) VALUES (?, ?, 'signin', ?)", id, goodName(choice.name), Date.now());
		this.activity.note(id, null, "change", { did: "added" });
		return id;
	}

	// ---- The owner's changes. changes.ts checks each one first ----

	changeAccess(id: string, { on, off, servicesOn, servicesOff }: Differences) {
		for (const service of servicesOff) this.db.run("DELETE FROM apps WHERE connection = ? AND app = ?", id, service);
		for (const service of servicesOn) this.db.run("INSERT INTO apps VALUES (?, ?)", id, service);
		for (const action of off) this.db.run("DELETE FROM actions WHERE connection = ? AND action = ?", id, action);
		for (const action of on) this.db.run("INSERT INTO actions VALUES (?, ?)", id, action);
		this.db.run("UPDATE connections SET version = version + 1 WHERE id = ?", id);
		if (on.length + off.length + servicesOn.length + servicesOff.length) this.activity.note(id, null, "change", { did: "access", on, off, servicesOn, servicesOff });
	}
	/** Adds an agent with a key. Only the key's fingerprint is kept. */
	addWithKey(name: string, days: number, keyHash: string): string {
		const id = random(9);
		this.db.run("INSERT INTO connections (id, name, kind, created, ends) VALUES (?, ?, 'key', ?, ?)", id, name, Date.now(), days ? Date.now() + days * DAY : null);
		this.db.run("INSERT INTO keys VALUES (?, ?)", keyHash, id);
		this.activity.note(id, null, "change", { did: "added" });
		return id;
	}
	revoke(id: string) {
		this.db.run("UPDATE connections SET revoked = ?, version = version + 1 WHERE id = ?", Date.now(), id);
		this.db.run("DELETE FROM apps WHERE connection = ?", id);
		this.db.run("DELETE FROM actions WHERE connection = ?", id);
		this.activity.note(id, null, "change", { did: "revoked" });
	}
}

/** What a change of access switches on and off. */
export interface Differences {
	on: string[];
	off: string[];
	servicesOn: string[];
	servicesOff: string[];
}

export function goodName(name: unknown): string {
	const text = typeof name === "string" ? name.trim() : "";
	if (text.length < 1 || text.length > 40 || /\p{Cc}/u.test(text)) throw new SafeError("Give it a name of up to 40 letters.");
	return text;
}
