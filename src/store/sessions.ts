/** Sessions of the owner's page. One ends after an hour without use, and after twelve in any case. */
import { hash, random } from "../shared/crypto";
import type { Database } from "./database";
import { MINUTE } from "./times";

const UNUSED = 60 * MINUTE;
const LONGEST = 720 * MINUTE;

export class Sessions {
	constructor(private db: Database) {}

	async start(githubId: number): Promise<string> {
		const session = random();
		const fingerprint = await hash(session);
		this.db.run("DELETE FROM sessions WHERE seen < ? OR started < ?", Date.now() - UNUSED, Date.now() - LONGEST);
		this.db.run("INSERT INTO sessions VALUES (?, ?, ?, ?)", fingerprint, githubId, Date.now(), Date.now());
		return session;
	}
	/** Whose session it is, by its fingerprint, or null when it has ended. */
	whose(fingerprint: string): number | null {
		const row = this.db.first("SELECT github, started, seen FROM sessions WHERE hash = ?", fingerprint);
		const now = Date.now();
		if (!row || now - (row.seen as number) > UNUSED || now - (row.started as number) > LONGEST) return null;
		if (now - (row.seen as number) > MINUTE) this.db.run("UPDATE sessions SET seen = ? WHERE hash = ?", now, fingerprint);
		return row.github as number;
	}
	end(fingerprint: string) {
		this.db.run("DELETE FROM sessions WHERE hash = ?", fingerprint);
	}
}
