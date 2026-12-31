/** Changes the owner makes on the page: what each one needs, and whether it can be made. */
import { hash, random } from "../shared/crypto";
import { SafeError } from "../shared/errors";
import { type Connections, type Differences, goodName } from "./connections";
import type { Database } from "./database";
import type { Answered, Page, Passkeys } from "./passkeys";

const KEY_DAYS = [30, 90, 365, 0];

/** Everything the owner can do on the page. */
export type Change =
	| { type: "access"; id: string; version: number; services: string[]; actions: string[] }
	| { type: "add"; name: string; days: number }
	| { type: "revoke"; id: string }
	| { type: "remove-passkey"; id: string };

export class Changes {
	constructor(
		private db: Database,
		private connections: Connections,
		private passkeys: Passkeys,
		/** What the code allows. A change can't go past it. */
		private allowed: ReadonlySet<string>,
		private services: ReadonlySet<string>,
	) {}

	/** Says whether a change needs the passkey. If so, the question it returns is good for that exact change, once. */
	async prepare(wanted: Change): Promise<{ passkey: false } | { passkey: true; challenge: string; allow: string[] }> {
		const { change, needsPasskey } = this.plan(wanted);
		if (!needsPasskey) return { passkey: false };
		const allow = this.passkeys.list().map(({ id }) => id);
		if (allow.length === 0) throw new SafeError("Add your passkey first.", 428);
		return { passkey: true, challenge: this.passkeys.ask(await about(change)), allow };
	}

	async apply(wanted: Change, proof: Answered | null, page: Page): Promise<{ id: string; key?: string }> {
		const first = this.plan(wanted);
		if (first.needsPasskey) await this.passkeys.check(proof, await about(first.change), page);
		const key = `ap_${random()}`;
		const keyHash = await hash(key);
		// Checked again, because something else may have happened while the passkey was checked. From here on nothing waits.
		const { change, needsPasskey, differences } = this.plan(wanted);
		if (needsPasskey && !first.needsPasskey) throw changedElsewhere();
		return this.db.together(() => {
			switch (change.type) {
				case "access":
					this.connections.changeAccess(change.id, differences);
					return { id: change.id };
				case "add":
					return { id: this.connections.addWithKey(change.name, change.days, keyHash), key };
				case "revoke":
					this.connections.revoke(change.id);
					return { id: change.id };
				case "remove-passkey":
					this.passkeys.remove(change.id);
					return { id: change.id };
			}
		});
	}

	/** Checks a change and puts it in one fixed form. Throws when it isn't possible. */
	private plan(change: Change): { change: Change; needsPasskey: boolean; differences: Differences } {
		const differences: Differences = { on: [], off: [], servicesOn: [], servicesOff: [] };
		switch (change?.type) {
			case "access": {
				const row = this.connections.active(change.id);
				if (!row) throw notActive();
				if (row.version !== change.version) throw changedElsewhere();
				const services = listOf(change.services, this.services);
				const actions = listOf(change.actions, this.allowed);
				const old = this.connections.access(change.id);
				const more = (now: string[], before: string[]) => now.filter((one) => !before.includes(one));
				differences.on = more(actions, old.actions);
				differences.off = more(old.actions, actions);
				differences.servicesOn = more(services, old.services);
				differences.servicesOff = more(old.services, services);
				return { change: { type: "access", id: change.id, version: change.version, services, actions }, needsPasskey: differences.on.length + differences.servicesOn.length > 0, differences };
			}
			case "add":
				if (!KEY_DAYS.includes(change.days)) throw new SafeError("Choose how long the key lasts.");
				return { change: { type: "add", name: goodName(change.name), days: change.days }, needsPasskey: true, differences };
			case "revoke": {
				const row = this.connections.find(String(change.id));
				if (!row || row.revoked !== null) throw notActive();
				return { change: { type: "revoke", id: String(change.id) }, needsPasskey: false, differences };
			}
			case "remove-passkey": {
				const known = this.passkeys.list();
				if (!known.some(({ id }) => id === String(change.id))) throw new SafeError("There is no such passkey.");
				if (known.length < 2) throw new SafeError("Add another passkey before you remove this one.");
				return { change: { type: "remove-passkey", id: String(change.id) }, needsPasskey: true, differences };
			}
			default:
				throw new SafeError("There is no such change.");
		}
	}
}

/** Ties a passkey question to one exact change. */
const about = async (change: Change) => `change:${await hash(JSON.stringify(change))}`;
const notActive = () => new SafeError("This connection isn't active any more.");
const changedElsewhere = () => new SafeError("This connection was changed somewhere else. Load the page again.", 409);

function listOf(values: unknown, known: ReadonlySet<string>): string[] {
	if (!Array.isArray(values) || values.length > 1000) throw new SafeError("That can't be read.");
	for (const value of values) if (typeof value !== "string" || !known.has(value)) throw new SafeError("The permissions in the code don't allow that.", 403);
	return [...new Set(values as string[])].sort();
}
