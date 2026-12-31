/** Things kept for ten minutes and taken once: half-finished sign-ins, and questions for a passkey. */
import { hash, random } from "../shared/crypto";
import type { Database } from "./database";
import { MINUTE } from "./times";

export class Once {
	constructor(private db: Database) {}

	/** Keeps something for whoever has the ID it returns. Only the ID's fingerprint is stored. */
	async hold(about: string): Promise<string> {
		const id = random();
		this.keep(await hash(id), about);
		return id;
	}
	async take(id: string): Promise<string | null> {
		return this.takeKept(await hash(id));
	}

	/** The same under an ID that is no secret, such as a passkey question. */
	keep(id: string, about: string) {
		this.db.run("DELETE FROM once WHERE expires < ?", Date.now());
		this.db.run("INSERT INTO once VALUES (?, ?, ?)", id, about, Date.now() + 10 * MINUTE);
	}
	takeKept(id: string): string | null {
		const row = this.db.first("DELETE FROM once WHERE id = ? RETURNING about, expires", id);
		return row && (row.expires as number) > Date.now() ? (row.about as string) : null;
	}
}
