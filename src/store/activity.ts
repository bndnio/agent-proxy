/** What agents used or were refused, and what the owner changed. Never what was read or written. */
import type { Reason } from "../gate/permission";
import type { Database } from "./database";
import { DAY, MINUTE } from "./times";

const KEEP_DAYS = 90;

export type Outcome = "ok" | "failed" | Reason | "gone" | "change";
/** What the owner changed. For "access", also what was switched on and off. */
export interface Detail {
	did: string;
	on?: string[];
	off?: string[];
	servicesOn?: string[];
	servicesOff?: string[];
}
export interface Line {
	id: number;
	at: number;
	connection: string | null;
	action: string | null;
	outcome: Outcome;
	detail: Detail | null;
}

// In the table a service is an app. See database.ts.
const outcomeToStore = (outcome: Outcome) => (outcome === "service" ? "app" : outcome);
const outcomeFromStore = (outcome: string) => (outcome === "app" ? "service" : outcome) as Outcome;
const detailToStore = ({ servicesOn: appsOn, servicesOff: appsOff, ...rest }: Detail) => JSON.stringify({ ...rest, appsOn, appsOff });
const detailFromStore = (stored: string): Detail => {
	const { appsOn: servicesOn, appsOff: servicesOff, ...rest } = JSON.parse(stored);
	return { ...rest, servicesOn, servicesOff };
};

export class Activity {
	constructor(private db: Database) {}

	note(connection: string | null, action: string | null, outcome: Outcome, detail?: Detail) {
		this.db.run("INSERT INTO log (at, connection, action, outcome, detail) VALUES (?, ?, ?, ?, ?)", Date.now(), connection, action, outcomeToStore(outcome), detail ? detailToStore(detail) : null);
	}

	/** Notes that a connection that is gone tried again, once a minute at most. */
	noteGone(connection: string) {
		const last = this.db.first("SELECT at FROM log WHERE connection = ? AND outcome = 'gone' ORDER BY id DESC LIMIT 1", connection);
		if (Date.now() - ((last?.at as number) ?? 0) > MINUTE) this.note(connection, null, "gone");
	}

	/** Once a day, forgets what is older than it keeps. */
	tidy() {
		const today = String(Math.floor(Date.now() / DAY));
		if (this.db.fact("tidied") === today) return;
		this.db.run("DELETE FROM log WHERE at < ?", Date.now() - KEEP_DAYS * DAY);
		this.db.setFact("tidied", today);
	}

	/** The newest first, up to 100. */
	list({ connection, kind, before }: { connection?: string; kind?: string; before?: number }): Line[] {
		const where = ["id < ?"];
		const values: SqlStorageValue[] = [before ?? Number.MAX_SAFE_INTEGER];
		if (connection) {
			where.push("connection = ?");
			values.push(connection);
		}
		if (kind === "refused") where.push("outcome IN ('code', 'app', 'off', 'gone')");
		if (kind === "changes") where.push("outcome = 'change'");
		return this.db.all(`SELECT * FROM log WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT 100`, ...values).map((row) => ({
			...(row as unknown as Line),
			outcome: outcomeFromStore(row.outcome as string),
			detail: row.detail === null ? null : detailFromStore(row.detail as string),
		}));
	}
}
